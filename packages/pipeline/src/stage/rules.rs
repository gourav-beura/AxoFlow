use alloc::string::String;

use super::action::{Action, Actor, Refusal, Step};
use super::state::{FAIL_FROM, JobState, NEEDS_FROM, SAVE_FROM, SKIP_FROM};
use super::{APPROVAL_WAIT_MS, Stage};

/// One move that was decided: the stage it came from, the new state, who made it, why, and when. The fields are
/// private, so the only way to get a change is [`decide`] or [`open`]. Outside the core it cannot be built by hand.
/// The literal below names all six fields and a real state, so the private fields are the only reason it fails:
///
/// ```compile_fail,E0451
/// use axoflow_pipeline::stage::{Actor, Change, open};
/// let next = open(false, false, 0, Actor::You, "").into_state();
/// let _ = Change {
///     from: None,
///     step: None,
///     by: Actor::You,
///     reason: String::new(),
///     at: 0,
///     next,
/// };
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    from: Option<Stage>,
    step: Option<Step>,
    by: Actor,
    reason: String,
    at: i64,
    next: JobState,
}

impl Change {
    /// The stage the job came from. None for the first change, when the job is added.
    pub fn from(&self) -> Option<Stage> {
        self.from
    }

    /// The stage the job is in after the change.
    pub fn to(&self) -> Stage {
        self.next.stage()
    }

    /// The step, or None for the first change.
    pub fn step(&self) -> Option<Step> {
        self.step
    }

    /// The action name stored in the history: `added` for the first change.
    pub fn action_name(&self) -> &'static str {
        self.step.map_or("added", Step::as_str)
    }

    pub fn by(&self) -> &Actor {
        &self.by
    }

    pub fn reason(&self) -> &str {
        &self.reason
    }

    /// The time of the change, in epoch milliseconds.
    pub fn at(&self) -> i64 {
        self.at
    }

    /// The state after the change.
    pub fn state(&self) -> &JobState {
        &self.next
    }

    pub fn into_state(self) -> JobState {
        self.next
    }
}

/// The first change: a job is added in `found`.
pub fn open(
    guided: bool,
    sent_by_you: bool,
    now: i64,
    by: Actor,
    reason: impl Into<String>,
) -> Change {
    Change {
        from: None,
        step: None,
        by,
        reason: reason.into(),
        at: now,
        next: JobState::new(Stage::Found, guided, sent_by_you, now),
    }
}

/// Decides one move from the state. `now` is epoch milliseconds. A refused move returns a reason and changes nothing.
pub fn decide(state: &JobState, action: &Action, now: i64) -> Result<Change, Refusal> {
    let step = action.step();
    if step.is_yours() && !matches!(action.by(), Actor::You) {
        return Err(Refusal::NotYou { step });
    }
    let next = transition(state, step, now)?;
    Ok(Change {
        from: Some(state.stage()),
        step: Some(step),
        by: action.by().clone(),
        reason: String::from(action.reason()),
        at: now,
        next,
    })
}

fn allowed(state: &JobState, step: Step, from: &[Stage]) -> Result<(), Refusal> {
    if from.contains(&state.stage()) {
        Ok(())
    } else {
        Err(Refusal::NotFrom {
            step,
            stage: state.stage(),
        })
    }
}

fn simple(
    state: &JobState,
    step: Step,
    from: &[Stage],
    to: Stage,
    now: i64,
) -> Result<JobState, Refusal> {
    allowed(state, step, from)?;
    Ok(state.enter(to, state.stage(), now))
}

fn maybe_refused(state: &JobState, step: Step) -> Result<(), Refusal> {
    if state.maybe_submitted() {
        Err(Refusal::MaybeSubmitted { step })
    } else {
        Ok(())
    }
}

/// Puts a job back from its holding stage to `to`. A job that had been approved returns to `awaiting_approval`
/// instead, when `approval_applies` (restore and bring back). A rule that stopped the job is overruled when it goes
/// back to `found`.
fn return_to(state: &JobState, to: Stage, now: i64, approval_applies: bool) -> JobState {
    let next = if approval_applies && state.approved() {
        state
            .leave_hold(Stage::AwaitingApproval, now)
            .cleared_approval()
    } else {
        state.leave_hold(to, now)
    };
    if next.stage() == Stage::Found {
        next.overrule_stopped_by()
    } else {
        next
    }
}

/// The table of moves in ADR-0033. Every pair that is not listed is refused.
fn transition(state: &JobState, step: Step, now: i64) -> Result<JobState, Refusal> {
    match step {
        Step::Stopped(rule) => {
            allowed(state, step, &[Stage::Found])?;
            if state.overruled().contains(&rule) {
                return Err(Refusal::RuleOverruled(rule));
            }
            let to = if state.sent_by_you() {
                Stage::NeedsYou
            } else {
                Stage::Skipped
            };
            Ok(state
                .enter(to, Stage::Found, now)
                .with_stopped_by(Some(rule)))
        }
        Step::Shortlist => simple(state, step, &[Stage::Found], Stage::Shortlisted, now),
        Step::TakeBack => {
            allowed(
                state,
                step,
                &[
                    Stage::Shortlisted,
                    Stage::Drafted,
                    Stage::AwaitingApproval,
                    Stage::Ready,
                    Stage::NeedsYou,
                ],
            )?;
            maybe_refused(state, step)?;
            Ok(state
                .enter(Stage::Found, state.stage(), now)
                .with_review_rounds(0)
                .cleared_approval())
        }
        Step::DraftWritten => simple(state, step, &[Stage::Shortlisted], Stage::Drafted, now),
        Step::ReviewPassed => {
            allowed(state, step, &[Stage::Drafted])?;
            Ok(state
                .enter(Stage::AwaitingApproval, Stage::Drafted, now)
                .with_review_rounds(0))
        }
        Step::ReviewFindings => {
            allowed(state, step, &[Stage::Drafted])?;
            let rounds = state.review_rounds().saturating_add(1);
            if rounds >= 3 {
                Ok(state
                    .enter(Stage::NeedsYou, Stage::Drafted, now)
                    .with_review_rounds(0))
            } else {
                Ok(state
                    .enter(Stage::Shortlisted, Stage::Drafted, now)
                    .with_review_rounds(rounds))
            }
        }
        Step::Approve => {
            allowed(state, step, &[Stage::AwaitingApproval])?;
            let to = if state.guided() {
                Stage::WithYou
            } else {
                Stage::Ready
            };
            Ok(state.enter(to, Stage::AwaitingApproval, now))
        }
        Step::SendBack => {
            allowed(
                state,
                step,
                &[Stage::AwaitingApproval, Stage::Ready, Stage::NeedsYou],
            )?;
            maybe_refused(state, step)?;
            // From needs you, only a job that stopped while its letter was written or reviewed.
            if state.stage() == Stage::NeedsYou
                && !matches!(
                    state.left_for_needs_you(),
                    Some(Stage::Shortlisted | Stage::Drafted)
                )
            {
                return Err(Refusal::NotFrom {
                    step,
                    stage: state.stage(),
                });
            }
            Ok(state
                .enter(Stage::Shortlisted, state.stage(), now)
                .with_review_rounds(0)
                .cleared_approval())
        }
        Step::WaitedTooLong => {
            allowed(state, step, &[Stage::AwaitingApproval])?;
            if now.saturating_sub(state.entered_at()) < APPROVAL_WAIT_MS {
                return Err(Refusal::NotWaitedLongEnough);
            }
            Ok(state.enter(Stage::Skipped, Stage::AwaitingApproval, now))
        }
        Step::PostingClosed => {
            allowed(state, step, &[Stage::Shortlisted, Stage::Ready])?;
            Ok(state.enter(Stage::Skipped, state.stage(), now))
        }
        Step::NewQuestion => {
            allowed(state, step, &[Stage::Ready])?;
            Ok(state
                .enter(Stage::Shortlisted, Stage::Ready, now)
                .with_review_rounds(0)
                .cleared_approval())
        }
        Step::FilledInDryRun => simple(state, step, &[Stage::Ready], Stage::Filled, now),
        Step::DryRunOff => simple(state, step, &[Stage::Filled], Stage::AwaitingApproval, now),
        Step::StartSubmitting => {
            allowed(state, step, &[Stage::Ready])?;
            Ok(state
                .enter(Stage::Submitting, Stage::Ready, now)
                .with_maybe_submitted(true))
        }
        Step::YouStartSubmitting => {
            allowed(
                state,
                step,
                &[
                    Stage::Shortlisted,
                    Stage::Drafted,
                    Stage::AwaitingApproval,
                    Stage::Ready,
                    Stage::NeedsYou,
                ],
            )?;
            let next = if state.stage() == Stage::NeedsYou {
                state.leave_hold(Stage::Submitting, now)
            } else {
                state.enter(Stage::Submitting, state.stage(), now)
            };
            Ok(next.with_maybe_submitted(true))
        }
        Step::CodeNeeded => simple(state, step, &[Stage::Submitting], Stage::WaitingCode, now),
        Step::CodeFound => simple(state, step, &[Stage::WaitingCode], Stage::Submitting, now),
        Step::ConfirmationSeen => simple(state, step, &[Stage::Submitting], Stage::Submitted, now),
        Step::YouSubmitted => {
            allowed(state, step, &[Stage::WithYou])?;
            Ok(state
                .enter(Stage::Submitted, Stage::WithYou, now)
                .with_maybe_submitted(true))
        }
        Step::YouSubmittedForm => {
            allowed(
                state,
                step,
                &[
                    Stage::Shortlisted,
                    Stage::Drafted,
                    Stage::AwaitingApproval,
                    Stage::Ready,
                    Stage::NeedsYou,
                ],
            )?;
            let next = if state.stage() == Stage::NeedsYou {
                state.leave_hold(Stage::Submitted, now)
            } else {
                state.enter(Stage::Submitted, state.stage(), now)
            };
            Ok(next.with_maybe_submitted(true))
        }
        Step::ConfirmationEmail => simple(state, step, &[Stage::Submitted], Stage::Confirmed, now),
        Step::NeedsYou => {
            allowed(state, step, &NEEDS_FROM)?;
            Ok(state.enter(Stage::NeedsYou, state.stage(), now))
        }
        Step::PutBack => {
            allowed(state, step, &[Stage::NeedsYou])?;
            maybe_refused(state, step)?;
            let to = state.left_for_needs_you().ok_or(Refusal::NotFrom {
                step,
                stage: state.stage(),
            })?;
            Ok(return_to(state, to, now, false))
        }
        Step::NotSent => {
            allowed(state, step, &[Stage::NeedsYou])?;
            if !state.maybe_submitted() {
                return Err(Refusal::NotMaybeSubmitted { step });
            }
            Ok(state
                .leave_hold(Stage::Ready, now)
                .with_maybe_submitted(false))
        }
        Step::Skip => {
            allowed(state, step, &SKIP_FROM)?;
            Ok(state.enter(Stage::Skipped, state.stage(), now))
        }
        Step::Save => {
            allowed(state, step, &SAVE_FROM)?;
            maybe_refused(state, step)?;
            Ok(state.enter(Stage::Saved, state.stage(), now))
        }
        Step::BringBack => {
            allowed(state, step, &[Stage::Saved])?;
            let to = state.left_for_saved().ok_or(Refusal::NotFrom {
                step,
                stage: state.stage(),
            })?;
            Ok(return_to(state, to, now, true))
        }
        Step::Fail => {
            allowed(state, step, &FAIL_FROM)?;
            Ok(state.enter(Stage::Failed, state.stage(), now))
        }
        Step::Restore => {
            allowed(state, step, &[Stage::Skipped, Stage::Failed])?;
            maybe_refused(state, step)?;
            let to = state.left_for_skipped().ok_or(Refusal::NotFrom {
                step,
                stage: state.stage(),
            })?;
            Ok(return_to(state, to, now, true))
        }
    }
}
