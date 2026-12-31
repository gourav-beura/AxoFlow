//! The lease rules: which stages each queue hands out, what an expired lease does, whether a start of submitting may
//! go ahead, whether a job may be paused, and whether a claim survives a move. The adapter in `packages/db` keeps the
//! claims and the clock; these functions take the counts and flags they need and read no clock.
//! The design is in `docs/adr/0036-job-leases.md`.
//!
//! The apply queue's rules are here too, because a queued job stays held: which job can be added, which is queued, and
//! what a press does to it (`docs/adr/0060-apply-queue.md`). A held job that was released for writing is taken by the
//! Writer and Reviewer only (`docs/adr/0061-writer-and-reviewer.md`).

use crate::stage::{Stage, Step};

/// A queue of work that a loop asks for. Each one hands out the stages below.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Queue {
    /// Screening and drafting: `found`, `shortlisted` and `drafted`.
    Prepare,
    /// Filling and submitting: `ready`.
    Apply,
}

impl Queue {
    /// The queue's name, as the tools server takes it.
    pub fn as_str(self) -> &'static str {
        match self {
            Queue::Prepare => "prepare",
            Queue::Apply => "apply",
        }
    }

    /// The queue with this name, or None.
    pub fn from_name(name: &str) -> Option<Queue> {
        match name {
            "prepare" => Some(Queue::Prepare),
            "apply" => Some(Queue::Apply),
            _ => None,
        }
    }

    /// The stages this queue hands out.
    pub fn stages(self) -> &'static [Stage] {
        match self {
            Queue::Prepare => &[Stage::Found, Stage::Shortlisted, Stage::Drafted],
            Queue::Apply => &[Stage::Ready],
        }
    }
}

/// The queue that hands out a stage, or None. `waiting_code` is not handed out: its worker still holds it, and if
/// that worker dies the job goes to `needs_you`.
pub fn queue_of(stage: Stage) -> Option<Queue> {
    [Queue::Prepare, Queue::Apply]
        .into_iter()
        .find(|queue| queue.stages().contains(&stage))
}

/// The third expiry of one job sends it to `needs_you`.
pub const EXPIRIES_BEFORE_YOU: u32 = 3;

/// What an expired lease does to a job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Expiry {
    /// The job is available to pick up again, in the same stage.
    Available,
    /// The job goes to `needs_you`. `maybe_submitted` is true when the lease ran out during a submit.
    NeedsYou { maybe_submitted: bool },
}

/// What an expired lease does. `expiries` counts this expiry too, so the first expiry is 1. An expiry in `submitting`
/// or `waiting_code` always goes to `needs_you`, marked maybe submitted.
pub fn on_expiry(stage: Stage, expiries: u32) -> Expiry {
    if matches!(stage, Stage::Submitting | Stage::WaitingCode) {
        Expiry::NeedsYou {
            maybe_submitted: true,
        }
    } else if expiries >= EXPIRIES_BEFORE_YOU {
        Expiry::NeedsYou {
            maybe_submitted: false,
        }
    } else {
        Expiry::Available
    }
}

/// Why a start of submitting is refused. The state does not change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartRefusal {
    /// Pause all is on.
    PausedAll,
    /// This job is paused.
    PausedJob,
    /// Today's starts have reached the daily cap.
    CapReached,
}

/// Whether a job may start submitting. `sent_today` counts the starts already made today, in the run's time zone. A
/// cap that is zero, or lower than the count, is reached.
pub fn may_start_submitting(
    paused_all: bool,
    paused_job: bool,
    cap: i64,
    sent_today: i64,
) -> Result<(), StartRefusal> {
    if paused_all {
        return Err(StartRefusal::PausedAll);
    }
    if paused_job {
        return Err(StartRefusal::PausedJob);
    }
    if sent_today >= cap {
        return Err(StartRefusal::CapReached);
    }
    Ok(())
}

/// Whether a job in `stage` may be paused. A job that may be submitting cannot be paused.
pub fn may_pause(stage: Stage) -> bool {
    !matches!(stage, Stage::Submitting | Stage::WaitingCode)
}

/// Whether a claim survives a report that moves the job to `to`. A claim ends when a report moves the job out of the
/// stage it was picked up in. The exception is `submitting` and `waiting_code`, where the same worker keeps the job
/// because the browser tab must stay open.
pub fn claim_survives(to: Stage) -> bool {
    matches!(to, Stage::Submitting | Stage::WaitingCode)
}

/// Whether a pickup or a claim may take a job. A held job is taken only when it was released for writing and is in a
/// stage the Writer or Reviewer works.
pub fn may_claim(stage: Stage, held: bool, released: bool) -> bool {
    queue_of(stage).is_some()
        && (!held || (released && matches!(stage, Stage::Shortlisted | Stage::Drafted)))
}

/// Where a job stands with your apply queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyQueue {
    /// Neither queued nor one you can add.
    NotOffered,
    /// A pulled job in `found` that its board still lists.
    CanAdd,
    /// You added it before letters were written. It is `shortlisted`, held and not released.
    Queued,
    /// Queued, and the last search no longer listed it as a match.
    QueuedUnlisted,
    /// Its letter is being written, waits for you, is approved, or needs you. You can take it back.
    Started,
}

impl ApplyQueue {
    /// The name the API sends.
    pub fn as_str(self) -> &'static str {
        match self {
            ApplyQueue::NotOffered => "not_offered",
            ApplyQueue::CanAdd => "can_add",
            ApplyQueue::Queued => "queued",
            ApplyQueue::QueuedUnlisted => "queued_unlisted",
            ApplyQueue::Started => "started",
        }
    }
}

/// Where a job stands, from its stage, its flags and whether it was released. A job that is not held is in the prepare
/// queue's reach, so it is never offered and never counts as queued.
pub fn apply_queue(stage: Stage, held: bool, listed: bool, released: bool) -> ApplyQueue {
    if !held {
        return ApplyQueue::NotOffered;
    }
    match stage {
        Stage::Found if listed => ApplyQueue::CanAdd,
        Stage::Shortlisted if released => ApplyQueue::Started,
        Stage::Shortlisted if listed => ApplyQueue::Queued,
        Stage::Shortlisted => ApplyQueue::QueuedUnlisted,
        Stage::Drafted
        | Stage::AwaitingApproval
        | Stage::Ready
        | Stage::NeedsYou
        | Stage::Submitting
        | Stage::WaitingCode => ApplyQueue::Started,
        _ => ApplyQueue::NotOffered,
    }
}

/// Where a form you took over stands (docs/adr/0065-take-over.md). It is kept beside the job's stage, and a job that was
/// taken over stays marked for good.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TakenOver {
    /// You have the form, or had it, and nothing is known to have been sent.
    Open,
    /// Something was sent, or it is not known: whether you submitted is asked.
    Asked,
    /// You said that you submitted it.
    Submitted,
    /// Nothing was sent, or you said that it did not go through.
    NotSubmitted,
}

impl TakenOver {
    /// The name stored in the database and sent in the API.
    pub fn as_str(self) -> &'static str {
        match self {
            TakenOver::Open => "open",
            TakenOver::Asked => "asked",
            TakenOver::Submitted => "submitted",
            TakenOver::NotSubmitted => "not_submitted",
        }
    }

    pub fn from_name(name: &str) -> Option<TakenOver> {
        [
            TakenOver::Open,
            TakenOver::Asked,
            TakenOver::Submitted,
            TakenOver::NotSubmitted,
        ]
        .into_iter()
        .find(|state| state.as_str() == name)
    }

    /// Whether the job may not be filled, applied to again or taken back: a second application could follow.
    pub fn blocks(self) -> bool {
        self != TakenOver::NotSubmitted
    }
}

/// Whether you may take over the form of a job in this state: one you applied to, held for you and not yet submitted.
pub fn may_take_over(stage: Stage, held: bool, taken: Option<TakenOver>) -> bool {
    held && taken != Some(TakenOver::Submitted)
        && matches!(
            stage,
            Stage::Shortlisted
                | Stage::Drafted
                | Stage::AwaitingApproval
                | Stage::Ready
                | Stage::NeedsYou
                | Stage::Submitting
                | Stage::WaitingCode
        )
}

/// What you ask of the apply queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueueRequest {
    Add,
    TakeBack,
}

/// What a request does to a job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueueMove {
    /// Ask the stage rules for this step, as you.
    Make(Step),
    /// Release a job that was queued before letters were written. No stage changes.
    Release,
    /// The job is already where you asked for it to be. Nothing is written.
    AlreadyDone,
    /// The job cannot be moved that way.
    Refused,
}

/// What a request does, from the job's stage and its flags. `Make(Shortlist)` and `Release` release the job for
/// writing, and `Make(TakeBack)` ends that.
pub fn queue_move(
    request: QueueRequest,
    stage: Stage,
    held: bool,
    listed: bool,
    released: bool,
) -> QueueMove {
    match (request, apply_queue(stage, held, listed, released)) {
        (QueueRequest::Add, ApplyQueue::CanAdd) => QueueMove::Make(Step::Shortlist),
        (QueueRequest::Add, ApplyQueue::Queued | ApplyQueue::QueuedUnlisted) => QueueMove::Release,
        (QueueRequest::Add, ApplyQueue::Started) => QueueMove::AlreadyDone,
        (QueueRequest::TakeBack, ApplyQueue::Started)
            if matches!(stage, Stage::Submitting | Stage::WaitingCode) =>
        {
            QueueMove::Refused
        }
        (
            QueueRequest::TakeBack,
            ApplyQueue::Queued | ApplyQueue::QueuedUnlisted | ApplyQueue::Started,
        ) => QueueMove::Make(Step::TakeBack),
        (QueueRequest::TakeBack, _) if stage == Stage::Found => QueueMove::AlreadyDone,
        _ => QueueMove::Refused,
    }
}
