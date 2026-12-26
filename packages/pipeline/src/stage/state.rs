use alloc::vec::Vec;

use super::Stage;
use crate::screen::Rule;

/// Where a job can come from before it is saved, skipped, failed or sent to you. The table of moves allows these.
pub(super) const NEEDS_FROM: [Stage; 8] = [
    Stage::Found,
    Stage::Shortlisted,
    Stage::Drafted,
    Stage::AwaitingApproval,
    Stage::Ready,
    Stage::Submitting,
    Stage::WaitingCode,
    Stage::WithYou,
];
pub(super) const SAVE_FROM: [Stage; 8] = [
    Stage::Found,
    Stage::Shortlisted,
    Stage::Drafted,
    Stage::AwaitingApproval,
    Stage::Ready,
    Stage::Filled,
    Stage::WithYou,
    Stage::NeedsYou,
];
pub(super) const SKIP_FROM: [Stage; 9] = [
    Stage::Found,
    Stage::Shortlisted,
    Stage::Drafted,
    Stage::AwaitingApproval,
    Stage::Ready,
    Stage::Filled,
    Stage::WithYou,
    Stage::NeedsYou,
    Stage::Saved,
];
pub(super) const FAIL_FROM: [Stage; 4] = [
    Stage::Found,
    Stage::Shortlisted,
    Stage::Drafted,
    Stage::Ready,
];

/// A job's stage and everything the rules need to decide its next move. The fields are private: a state is read
/// through the getters, and it is built by [`JobState::restore`] from a stored row or by [`super::open`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobState {
    stage: Stage,
    guided: bool,
    sent_by_you: bool,
    left_for_needs_you: Option<Stage>,
    left_for_saved: Option<Stage>,
    left_for_skipped: Option<Stage>,
    maybe_submitted: bool,
    review_rounds: u8,
    stopped_by: Option<Rule>,
    overruled: Vec<Rule>,
    approved: bool,
    entered_at: i64,
}

/// The values a stored row holds, as the adapter reads them. [`JobState::restore`] checks them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stored {
    pub stage: Stage,
    pub guided: bool,
    pub sent_by_you: bool,
    pub left_for_needs_you: Option<Stage>,
    pub left_for_saved: Option<Stage>,
    pub left_for_skipped: Option<Stage>,
    pub maybe_submitted: bool,
    pub review_rounds: u8,
    pub stopped_by: Option<Rule>,
    pub overruled: Vec<Rule>,
    pub approved: bool,
    pub entered_at: i64,
}

/// A stored state the rules cannot accept. The field names the stage-left value or the rule involved.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StateError {
    /// A stage-left value is missing, set when it does not apply, or not a stage the move could come from.
    StageLeft(&'static str),
    /// The maybe-submitted mark does not match the stage.
    MaybeSubmitted,
    /// Review rounds count 0, 1 or 2; the third round moves the job.
    ReviewRounds(u8),
    /// The overruled list repeats a rule.
    RepeatedRule(Rule),
    /// A guided job is never in ready, submitting, waiting for a code or filled, and a job that is not guided is never
    /// with you.
    Guided,
    /// A stage left of ready, filled or with you means the job was approved, and the approval flag says so.
    Approved,
}

impl core::fmt::Display for StateError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            StateError::StageLeft(which) => {
                write!(f, "the stage left for {which} does not fit the stage")
            }
            StateError::MaybeSubmitted => {
                write!(f, "the maybe-submitted mark does not fit the stage")
            }
            StateError::ReviewRounds(rounds) => {
                write!(f, "review rounds {rounds} is not 0, 1 or 2")
            }
            StateError::RepeatedRule(rule) => {
                write!(f, "the overruled list repeats {}", rule.as_str())
            }
            StateError::Guided => write!(f, "the guided flag does not fit the stage"),
            StateError::Approved => write!(f, "the approval flag does not fit the stages it left"),
        }
    }
}

impl core::error::Error for StateError {}

impl JobState {
    /// Checks a stored state and builds it. Each stage-left value is present exactly when it applies, and the
    /// mark for a possible submit fits the stage.
    pub fn restore(stored: Stored) -> Result<JobState, StateError> {
        let Stored {
            stage,
            guided,
            sent_by_you,
            left_for_needs_you,
            left_for_saved,
            left_for_skipped,
            maybe_submitted,
            review_rounds,
            stopped_by,
            overruled,
            approved,
            entered_at,
        } = stored;

        // Skipped or failed holds the stage it left. Saved holds one too, and a skipped job can have come from saved.
        let skipped_or_failed = matches!(stage, Stage::Skipped | Stage::Failed);
        if left_for_skipped.is_some() != skipped_or_failed {
            return Err(StateError::StageLeft("skipped or failed"));
        }
        match (stage, left_for_skipped) {
            (Stage::Skipped, Some(from)) if !SKIP_FROM.contains(&from) => {
                return Err(StateError::StageLeft("skipped or failed"));
            }
            (Stage::Failed, Some(from)) if !FAIL_FROM.contains(&from) => {
                return Err(StateError::StageLeft("skipped or failed"));
            }
            _ => {}
        }

        let saved_here = stage == Stage::Saved || left_for_skipped == Some(Stage::Saved);
        if left_for_saved.is_some() != saved_here {
            return Err(StateError::StageLeft("saved"));
        }
        if left_for_saved.is_some_and(|from| !SAVE_FROM.contains(&from)) {
            return Err(StateError::StageLeft("saved"));
        }

        let needs_here = stage == Stage::NeedsYou
            || left_for_saved == Some(Stage::NeedsYou)
            || left_for_skipped == Some(Stage::NeedsYou);
        if left_for_needs_you.is_some() != needs_here {
            return Err(StateError::StageLeft("needs you"));
        }
        if left_for_needs_you.is_some_and(|from| !NEEDS_FROM.contains(&from)) {
            return Err(StateError::StageLeft("needs you"));
        }

        let submitting_like = matches!(
            stage,
            Stage::Submitting | Stage::WaitingCode | Stage::Submitted | Stage::Confirmed
        );
        let may_be_submitted_here =
            submitting_like || stage == Stage::NeedsYou || stage == Stage::Skipped;
        if (submitting_like && !maybe_submitted) || (maybe_submitted && !may_be_submitted_here) {
            return Err(StateError::MaybeSubmitted);
        }
        if maybe_submitted
            && stage == Stage::NeedsYou
            && !matches!(
                left_for_needs_you,
                Some(Stage::Submitting | Stage::WaitingCode)
            )
        {
            return Err(StateError::MaybeSubmitted);
        }
        if maybe_submitted && stage == Stage::Skipped && left_for_skipped != Some(Stage::NeedsYou) {
            return Err(StateError::MaybeSubmitted);
        }

        // A guided job is never sent by the agent, so it never enters ready, submitting, waiting for a code or filled,
        // and a job that is not guided never enters with_you. The stage left counts too.
        let lefts = [left_for_needs_you, left_for_saved, left_for_skipped];
        let visited = |target: Stage| stage == target || lefts.contains(&Some(target));
        let agent_submits = [
            Stage::Ready,
            Stage::Submitting,
            Stage::WaitingCode,
            Stage::Filled,
        ];
        if (guided && agent_submits.iter().any(|target| visited(*target)))
            || (!guided && visited(Stage::WithYou))
        {
            return Err(StateError::Guided);
        }
        // Approved is set when a job leaves ready, filled or with you, and stays set. A stage left of one of those with
        // the flag clear is a row the moves cannot produce.
        let left_approval = |from: &Option<Stage>| {
            matches!(from, Some(Stage::Ready | Stage::Filled | Stage::WithYou))
        };
        if !approved && lefts.iter().any(left_approval) {
            return Err(StateError::Approved);
        }
        // A job that left a submit stage for needs you may have been submitted, and keeps the mark until you confirm.
        if matches!(
            left_for_needs_you,
            Some(Stage::Submitting | Stage::WaitingCode)
        ) && !maybe_submitted
        {
            return Err(StateError::MaybeSubmitted);
        }

        if review_rounds > 2 {
            return Err(StateError::ReviewRounds(review_rounds));
        }
        for (index, rule) in overruled.iter().enumerate() {
            if overruled[..index].contains(rule) {
                return Err(StateError::RepeatedRule(*rule));
            }
        }

        Ok(JobState {
            stage,
            guided,
            sent_by_you,
            left_for_needs_you,
            left_for_saved,
            left_for_skipped,
            maybe_submitted,
            review_rounds,
            stopped_by,
            overruled,
            approved,
            entered_at,
        })
    }

    pub fn stage(&self) -> Stage {
        self.stage
    }

    /// True when the job is guided: you submit it yourself, and it is never sent by the agent.
    pub fn guided(&self) -> bool {
        self.guided
    }

    /// True when you sent the link yourself, so a rule that stops it asks you instead of skipping it.
    pub fn sent_by_you(&self) -> bool {
        self.sent_by_you
    }

    pub fn left_for_needs_you(&self) -> Option<Stage> {
        self.left_for_needs_you
    }

    pub fn left_for_saved(&self) -> Option<Stage> {
        self.left_for_saved
    }

    /// The stage left for `skipped` or `failed`.
    pub fn left_for_skipped(&self) -> Option<Stage> {
        self.left_for_skipped
    }

    pub fn maybe_submitted(&self) -> bool {
        self.maybe_submitted
    }

    pub fn review_rounds(&self) -> u8 {
        self.review_rounds
    }

    /// The rule that stopped the job and has not yet been restored past.
    pub fn stopped_by(&self) -> Option<Rule> {
        self.stopped_by
    }

    pub fn overruled(&self) -> &[Rule] {
        &self.overruled
    }

    /// True when the job left `ready`, `filled` or `with_you` at some point since it was last approved again.
    pub fn approved(&self) -> bool {
        self.approved
    }

    /// When the job entered its current stage, in epoch milliseconds.
    pub fn entered_at(&self) -> i64 {
        self.entered_at
    }

    /// The fields as the adapter stores them.
    pub fn stored(&self) -> Stored {
        Stored {
            stage: self.stage,
            guided: self.guided,
            sent_by_you: self.sent_by_you,
            left_for_needs_you: self.left_for_needs_you,
            left_for_saved: self.left_for_saved,
            left_for_skipped: self.left_for_skipped,
            maybe_submitted: self.maybe_submitted,
            review_rounds: self.review_rounds,
            stopped_by: self.stopped_by,
            overruled: self.overruled.clone(),
            approved: self.approved,
            entered_at: self.entered_at,
        }
    }

    pub(super) fn new(stage: Stage, guided: bool, sent_by_you: bool, entered_at: i64) -> JobState {
        JobState {
            stage,
            guided,
            sent_by_you,
            left_for_needs_you: None,
            left_for_saved: None,
            left_for_skipped: None,
            maybe_submitted: false,
            review_rounds: 0,
            stopped_by: None,
            overruled: Vec::new(),
            approved: false,
            entered_at,
        }
    }

    /// The state after the job enters `to` from `from`, at `now`. The stage it left is kept for the stage that
    /// holds it: needs you, saved, or skipped or failed.
    pub(super) fn enter(&self, to: Stage, from: Stage, now: i64) -> JobState {
        let mut next = self.clone();
        next.stage = to;
        next.entered_at = now;
        if matches!(from, Stage::Ready | Stage::Filled | Stage::WithYou) {
            next.approved = true;
        }
        match to {
            Stage::NeedsYou => next.left_for_needs_you = Some(from),
            Stage::Saved => next.left_for_saved = Some(from),
            Stage::Skipped | Stage::Failed => next.left_for_skipped = Some(from),
            _ => {}
        }
        next.prune();
        next
    }

    /// The state after the job returns from its holding stage to `to`, at `now`.
    pub(super) fn leave_hold(&self, to: Stage, now: i64) -> JobState {
        let mut next = self.clone();
        next.stage = to;
        next.entered_at = now;
        next.left_for_skipped = None;
        if self.stage == Stage::Saved {
            next.left_for_saved = None;
        }
        if self.stage == Stage::NeedsYou {
            next.left_for_needs_you = None;
        }
        next.prune();
        next
    }

    /// The state of an approved job that returns to `awaiting_approval`: it is a plain job again, and the stages it
    /// passed through are cleared.
    pub(super) fn cleared_approval(&self) -> JobState {
        let mut next = self.clone();
        next.approved = false;
        next.left_for_needs_you = None;
        next.left_for_saved = None;
        next.left_for_skipped = None;
        next.prune();
        next
    }

    /// Drops each stage-left value that no longer applies, so the state keeps the rule `restore` checks.
    fn prune(&mut self) {
        if self.stage != Stage::Saved && self.left_for_skipped != Some(Stage::Saved) {
            self.left_for_saved = None;
        }
        if self.stage != Stage::NeedsYou
            && self.left_for_saved != Some(Stage::NeedsYou)
            && self.left_for_skipped != Some(Stage::NeedsYou)
        {
            self.left_for_needs_you = None;
        }
        if !matches!(self.stage, Stage::Skipped | Stage::Failed) {
            self.left_for_skipped = None;
        }
        if !self.stage_may_be_submitted() {
            self.maybe_submitted = false;
        }
    }

    fn stage_may_be_submitted(&self) -> bool {
        matches!(
            self.stage,
            Stage::Submitting
                | Stage::WaitingCode
                | Stage::Submitted
                | Stage::Confirmed
                | Stage::NeedsYou
                | Stage::Skipped
        ) && self.maybe_submitted
    }

    pub(super) fn with_maybe_submitted(&self, value: bool) -> JobState {
        let mut next = self.clone();
        next.maybe_submitted = value;
        next
    }

    pub(super) fn with_review_rounds(&self, rounds: u8) -> JobState {
        let mut next = self.clone();
        next.review_rounds = rounds;
        next
    }

    pub(super) fn with_stopped_by(&self, rule: Option<Rule>) -> JobState {
        let mut next = self.clone();
        next.stopped_by = rule;
        next
    }

    /// Called when a job goes back to `found`: the rule that stopped it is now overruled, and is listed once.
    pub(super) fn overrule_stopped_by(&self) -> JobState {
        let mut next = self.clone();
        if let Some(rule) = next.stopped_by.take()
            && !next.overruled.contains(&rule)
        {
            next.overruled.push(rule);
        }
        next
    }
}
