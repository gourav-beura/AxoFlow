//! The table of moves (AC1), the review rounds, the seven-day wait, the maybe-submitted mark and the stage names.
//! Each test builds a state with real moves or a checked restore, then asks `decide` for one move.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    reason = "a test builds its fixture and unwraps it; a failed build should fail the test"
)]

use axoflow_pipeline::Rule;
use axoflow_pipeline::stage::{
    APPROVAL_WAIT_MS, Action, Actor, JobState, Refusal, Stage, StateError, Step, Stored, decide,
    open,
};

const T0: i64 = 1_000;

fn you() -> Actor {
    Actor::You
}

fn station() -> Actor {
    Actor::station("writer").unwrap()
}

/// Applies one move, and returns the new state.
fn go(state: &JobState, step: Step, by: Actor, now: i64) -> JobState {
    decide(state, &Action::new(step, by, "test"), now)
        .expect("the move is allowed")
        .into_state()
}

/// A stored state with the stage-left values that the stage needs.
pub fn stored(stage: Stage) -> Stored {
    let mut s = Stored {
        stage,
        guided: stage == Stage::WithYou,
        sent_by_you: false,
        left_for_needs_you: None,
        left_for_saved: None,
        left_for_skipped: None,
        maybe_submitted: false,
        review_rounds: 0,
        stopped_by: None,
        overruled: Vec::new(),
        approved: false,
        entered_at: T0,
    };
    match stage {
        Stage::NeedsYou => s.left_for_needs_you = Some(Stage::Drafted),
        Stage::Saved => s.left_for_saved = Some(Stage::Drafted),
        Stage::Skipped | Stage::Failed => s.left_for_skipped = Some(Stage::Drafted),
        Stage::Submitting | Stage::WaitingCode | Stage::Submitted | Stage::Confirmed => {
            s.maybe_submitted = true
        }
        _ => {}
    }
    s
}

pub fn fixture(stage: Stage) -> JobState {
    JobState::restore(stored(stage)).expect("a fixture is a valid state")
}

/// The steps in the table, with one stopping rule for the `Stopped` step.
pub fn all_steps() -> Vec<Step> {
    vec![
        Step::Stopped(Rule::Location),
        Step::Shortlist,
        Step::TakeBack,
        Step::DraftWritten,
        Step::ReviewPassed,
        Step::ReviewFindings,
        Step::Approve,
        Step::SendBack,
        Step::WaitedTooLong,
        Step::PostingClosed,
        Step::NewQuestion,
        Step::FilledInDryRun,
        Step::DryRunOff,
        Step::StartSubmitting,
        Step::YouStartSubmitting,
        Step::CodeNeeded,
        Step::CodeFound,
        Step::ConfirmationSeen,
        Step::YouSubmitted,
        Step::YouSubmittedForm,
        Step::ConfirmationEmail,
        Step::NeedsYou,
        Step::PutBack,
        Step::NotSent,
        Step::Skip,
        Step::Save,
        Step::BringBack,
        Step::Fail,
        Step::Restore,
    ]
}

/// Every pair in the table of moves, as (from, step, to), for a job that is guided only when it is with you, was not
/// sent by you and has never been approved. `Approve` and the restores are checked with the fixture in each test.
fn table() -> Vec<(Stage, Step, Stage)> {
    vec![
        (Stage::Found, Step::Stopped(Rule::Location), Stage::Skipped),
        (Stage::Found, Step::Shortlist, Stage::Shortlisted),
        (Stage::Found, Step::NeedsYou, Stage::NeedsYou),
        (Stage::Found, Step::Skip, Stage::Skipped),
        (Stage::Found, Step::Save, Stage::Saved),
        (Stage::Found, Step::Fail, Stage::Failed),
        (Stage::Shortlisted, Step::TakeBack, Stage::Found),
        (Stage::Shortlisted, Step::DraftWritten, Stage::Drafted),
        (Stage::Shortlisted, Step::PostingClosed, Stage::Skipped),
        (Stage::Shortlisted, Step::NeedsYou, Stage::NeedsYou),
        (Stage::Shortlisted, Step::Skip, Stage::Skipped),
        (Stage::Shortlisted, Step::Save, Stage::Saved),
        (Stage::Shortlisted, Step::Fail, Stage::Failed),
        (Stage::Drafted, Step::TakeBack, Stage::Found),
        (Stage::AwaitingApproval, Step::TakeBack, Stage::Found),
        (Stage::Ready, Step::TakeBack, Stage::Found),
        (Stage::NeedsYou, Step::TakeBack, Stage::Found),
        (Stage::Ready, Step::SendBack, Stage::Shortlisted),
        (Stage::NeedsYou, Step::SendBack, Stage::Shortlisted),
        (Stage::Drafted, Step::ReviewPassed, Stage::AwaitingApproval),
        (Stage::Drafted, Step::ReviewFindings, Stage::Shortlisted),
        (Stage::Drafted, Step::NeedsYou, Stage::NeedsYou),
        (Stage::Drafted, Step::Skip, Stage::Skipped),
        (Stage::Drafted, Step::Save, Stage::Saved),
        (Stage::Drafted, Step::Fail, Stage::Failed),
        (Stage::AwaitingApproval, Step::Approve, Stage::Ready),
        (Stage::AwaitingApproval, Step::SendBack, Stage::Shortlisted),
        (Stage::AwaitingApproval, Step::WaitedTooLong, Stage::Skipped),
        (Stage::AwaitingApproval, Step::NeedsYou, Stage::NeedsYou),
        (Stage::AwaitingApproval, Step::Skip, Stage::Skipped),
        (Stage::AwaitingApproval, Step::Save, Stage::Saved),
        (Stage::Ready, Step::PostingClosed, Stage::Skipped),
        (Stage::Ready, Step::NewQuestion, Stage::Shortlisted),
        (Stage::Ready, Step::FilledInDryRun, Stage::Filled),
        (Stage::Ready, Step::StartSubmitting, Stage::Submitting),
        (
            Stage::Shortlisted,
            Step::YouStartSubmitting,
            Stage::Submitting,
        ),
        (Stage::Drafted, Step::YouStartSubmitting, Stage::Submitting),
        (
            Stage::AwaitingApproval,
            Step::YouStartSubmitting,
            Stage::Submitting,
        ),
        (Stage::Ready, Step::YouStartSubmitting, Stage::Submitting),
        (Stage::NeedsYou, Step::YouStartSubmitting, Stage::Submitting),
        (Stage::Ready, Step::NeedsYou, Stage::NeedsYou),
        (Stage::Ready, Step::Skip, Stage::Skipped),
        (Stage::Ready, Step::Save, Stage::Saved),
        (Stage::Ready, Step::Fail, Stage::Failed),
        (Stage::Submitting, Step::CodeNeeded, Stage::WaitingCode),
        (Stage::Submitting, Step::ConfirmationSeen, Stage::Submitted),
        (Stage::Submitting, Step::NeedsYou, Stage::NeedsYou),
        (Stage::WaitingCode, Step::CodeFound, Stage::Submitting),
        (Stage::WaitingCode, Step::NeedsYou, Stage::NeedsYou),
        (Stage::Filled, Step::DryRunOff, Stage::AwaitingApproval),
        (Stage::Filled, Step::Skip, Stage::Skipped),
        (Stage::Filled, Step::Save, Stage::Saved),
        (Stage::Shortlisted, Step::YouSubmittedForm, Stage::Submitted),
        (Stage::Drafted, Step::YouSubmittedForm, Stage::Submitted),
        (
            Stage::AwaitingApproval,
            Step::YouSubmittedForm,
            Stage::Submitted,
        ),
        (Stage::Ready, Step::YouSubmittedForm, Stage::Submitted),
        (Stage::NeedsYou, Step::YouSubmittedForm, Stage::Submitted),
        (Stage::WithYou, Step::YouSubmitted, Stage::Submitted),
        (Stage::WithYou, Step::NeedsYou, Stage::NeedsYou),
        (Stage::WithYou, Step::Skip, Stage::Skipped),
        (Stage::WithYou, Step::Save, Stage::Saved),
        (Stage::Submitted, Step::ConfirmationEmail, Stage::Confirmed),
        (Stage::NeedsYou, Step::PutBack, Stage::Drafted),
        (Stage::NeedsYou, Step::Skip, Stage::Skipped),
        (Stage::NeedsYou, Step::Save, Stage::Saved),
        (Stage::Saved, Step::BringBack, Stage::Drafted),
        (Stage::Saved, Step::Skip, Stage::Skipped),
        (Stage::Skipped, Step::Restore, Stage::Drafted),
        (Stage::Failed, Step::Restore, Stage::Drafted),
    ]
}

#[test]
fn ac1_the_table_of_moves_holds_and_every_other_pair_is_refused() {
    let listed = table();
    for stage in Stage::ALL {
        for step in all_steps() {
            // The fixture keeps the stage-left value at Drafted, so a put back or a restore lands there.
            let state = fixture(stage);
            let action = Action::new(step, you(), "test");
            let result = decide(&state, &action, T0 + APPROVAL_WAIT_MS);
            let expected = listed
                .iter()
                .find(|(from, s, _)| *from == stage && same_step(*s, step))
                .map(|(_, _, to)| *to);
            match (expected, result) {
                (Some(to), Ok(change)) => {
                    assert_eq!(change.to(), to, "{stage:?} with {step:?}");
                    assert_eq!(change.from(), Some(stage));
                }
                (None, Err(refusal)) => {
                    assert!(
                        matches!(
                            refusal,
                            Refusal::NotFrom { .. }
                                | Refusal::MaybeSubmitted { .. }
                                | Refusal::NotMaybeSubmitted { .. }
                                | Refusal::RuleOverruled(_)
                                | Refusal::NotWaitedLongEnough
                        ),
                        "{stage:?} with {step:?} gives {refusal:?}"
                    );
                }
                (Some(to), Err(refusal)) => {
                    panic!("{stage:?} with {step:?} should go to {to:?}, refused {refusal:?}")
                }
                (None, Ok(change)) => panic!(
                    "{stage:?} with {step:?} should be refused, went to {:?}",
                    change.to()
                ),
            }
        }
    }
}

/// The `Stopped` step carries a rule, so two steps match when they are the same kind.
fn same_step(a: Step, b: Step) -> bool {
    match (a, b) {
        (Step::Stopped(_), Step::Stopped(_)) => true,
        _ => a == b,
    }
}

#[test]
fn ac1_approve_from_awaiting_goes_to_with_you_for_a_guided_job() {
    let mut stored_guided = stored(Stage::AwaitingApproval);
    stored_guided.guided = true;
    let state = JobState::restore(stored_guided).unwrap();
    let change = decide(&state, &Action::new(Step::Approve, you(), "ok"), T0).unwrap();
    assert_eq!(change.to(), Stage::WithYou);
}

#[test]
fn ac1_a_stopped_job_you_sent_goes_to_needs_you_not_skipped() {
    let state = open(false, true, T0, you(), "sent").into_state();
    let change = decide(
        &state,
        &Action::new(Step::Stopped(Rule::Title), station(), "title"),
        T0,
    )
    .unwrap();
    assert_eq!(change.to(), Stage::NeedsYou);
    assert_eq!(change.into_state().left_for_needs_you(), Some(Stage::Found));
}

#[test]
fn ac1_a_refusal_leaves_the_state_as_it_was() {
    let state = fixture(Stage::Ready);
    let before = state.clone();
    let result = decide(&state, &Action::new(Step::Shortlist, you(), "x"), T0);
    assert!(matches!(
        result,
        Err(Refusal::NotFrom {
            stage: Stage::Ready,
            ..
        })
    ));
    assert_eq!(state, before);
}

#[test]
fn ac1_the_first_change_has_no_stage_before_it() {
    let change = open(true, false, T0, station(), "added");
    assert_eq!(change.from(), None);
    assert_eq!(change.to(), Stage::Found);
    assert_eq!(change.action_name(), "added");
    assert!(change.state().guided());
    assert_eq!(change.by().as_str(), "writer");
}

#[test]
fn review_rounds_send_the_first_two_findings_back_and_the_third_to_needs_you() {
    let mut state = fixture(Stage::Drafted);
    state = go(&state, Step::ReviewFindings, station(), T0);
    assert_eq!(state.stage(), Stage::Shortlisted);
    assert_eq!(state.review_rounds(), 1);
    state = go(&state, Step::DraftWritten, station(), T0);
    state = go(&state, Step::ReviewFindings, station(), T0);
    assert_eq!(state.stage(), Stage::Shortlisted);
    assert_eq!(state.review_rounds(), 2);
    state = go(&state, Step::DraftWritten, station(), T0);
    state = go(&state, Step::ReviewFindings, station(), T0);
    assert_eq!(state.stage(), Stage::NeedsYou);
    assert_eq!(state.left_for_needs_you(), Some(Stage::Drafted));
    assert_eq!(state.review_rounds(), 0);
}

#[test]
fn review_rounds_reset_on_a_pass() {
    let mut state = fixture(Stage::Drafted);
    state = go(&state, Step::ReviewFindings, station(), T0);
    state = go(&state, Step::DraftWritten, station(), T0);
    state = go(&state, Step::ReviewPassed, station(), T0);
    assert_eq!(state.review_rounds(), 0);
}

#[test]
fn waiting_exactly_seven_days_counts_as_too_long_and_one_millisecond_less_is_refused() {
    let state = fixture(Stage::AwaitingApproval);
    let almost = decide(
        &state,
        &Action::new(Step::WaitedTooLong, station(), "wait"),
        T0 + APPROVAL_WAIT_MS - 1,
    );
    assert!(matches!(almost, Err(Refusal::NotWaitedLongEnough)));
    let exact = decide(
        &state,
        &Action::new(Step::WaitedTooLong, station(), "wait"),
        T0 + APPROVAL_WAIT_MS,
    );
    assert_eq!(exact.unwrap().to(), Stage::Skipped);
}

#[test]
fn entering_a_stage_restarts_its_time() {
    let state = go(
        &fixture(Stage::Drafted),
        Step::ReviewPassed,
        station(),
        5_000,
    );
    assert_eq!(state.entered_at(), 5_000);
}

#[test]
fn start_submitting_marks_maybe_and_skip_keeps_the_mark_while_not_sent_clears_it() {
    let submitting = go(&fixture(Stage::Ready), Step::StartSubmitting, station(), T0);
    assert!(submitting.maybe_submitted());
    let needs = go(&submitting, Step::NeedsYou, station(), T0);
    assert!(needs.maybe_submitted());
    let skipped = go(&needs, Step::Skip, you(), T0);
    assert!(
        skipped.maybe_submitted(),
        "skipping does not clear the mark"
    );
    let needs_again = go(&submitting, Step::NeedsYou, station(), T0);
    let ready = go(&needs_again, Step::NotSent, you(), T0);
    assert_eq!(ready.stage(), Stage::Ready);
    assert!(!ready.maybe_submitted());
}

#[test]
fn a_maybe_submitted_job_cannot_be_saved_put_back_or_restored() {
    let needs = go(
        &go(&fixture(Stage::Ready), Step::StartSubmitting, station(), T0),
        Step::NeedsYou,
        station(),
        T0,
    );
    assert!(matches!(
        decide(&needs, &Action::new(Step::PutBack, you(), "r"), T0),
        Err(Refusal::MaybeSubmitted { .. })
    ));
    assert!(matches!(
        decide(&needs, &Action::new(Step::Save, you(), "r"), T0),
        Err(Refusal::MaybeSubmitted { .. })
    ));
    assert!(decide(&needs, &Action::new(Step::NotSent, you(), "r"), T0).is_ok());
}

#[test]
fn not_sent_is_refused_for_a_job_that_was_not_maybe_submitted() {
    let needs = fixture(Stage::NeedsYou);
    assert!(matches!(
        decide(&needs, &Action::new(Step::NotSent, you(), "r"), T0),
        Err(Refusal::NotMaybeSubmitted { .. })
    ));
}

/// A job that has been sent to submit and then stopped for you: needs you, maybe submitted.
fn maybe_submitted_needs_you() -> JobState {
    go(
        &go(&fixture(Stage::Ready), Step::StartSubmitting, station(), T0),
        Step::NeedsYou,
        station(),
        T0,
    )
}

#[test]
fn the_moves_that_are_yours_are_refused_for_a_station() {
    // Each of these is one of your moves in the table, from a stage where the table would allow it.
    let cases: Vec<(JobState, Step)> = vec![
        (fixture(Stage::AwaitingApproval), Step::Approve),
        (fixture(Stage::AwaitingApproval), Step::SendBack),
        (fixture(Stage::WithYou), Step::YouSubmitted),
        (fixture(Stage::NeedsYou), Step::PutBack),
        (maybe_submitted_needs_you(), Step::NotSent),
        (fixture(Stage::Found), Step::Skip),
        (fixture(Stage::Found), Step::Save),
        (fixture(Stage::Saved), Step::BringBack),
        (fixture(Stage::Skipped), Step::Restore),
        (fixture(Stage::Shortlisted), Step::TakeBack),
    ];
    for (state, step) in cases {
        let by_station = decide(&state, &Action::new(step, station(), "x"), T0);
        assert_eq!(
            by_station,
            Err(Refusal::NotYou { step }),
            "{step:?} from {:?} is yours",
            state.stage()
        );
        let by_you = decide(&state, &Action::new(step, you(), "x"), T0);
        assert!(
            !matches!(by_you, Err(Refusal::NotYou { .. })),
            "you may ask for {step:?}"
        );
    }
}

#[test]
fn restore_refuses_a_stored_submit_that_is_not_marked_and_a_guided_job_in_ready() {
    // Left submitting for needs you, without the mark.
    let mut needs = stored(Stage::NeedsYou);
    needs.left_for_needs_you = Some(Stage::Submitting);
    needs.maybe_submitted = false;
    assert_eq!(JobState::restore(needs), Err(StateError::MaybeSubmitted));

    // Left waiting for a code, for needs you, and then skipped, without the mark.
    let mut skipped = stored(Stage::Skipped);
    skipped.left_for_skipped = Some(Stage::NeedsYou);
    skipped.left_for_needs_you = Some(Stage::WaitingCode);
    skipped.maybe_submitted = false;
    assert_eq!(JobState::restore(skipped), Err(StateError::MaybeSubmitted));

    // A guided job never sits in ready: approve sends it to with_you.
    let mut guided_ready = stored(Stage::Ready);
    guided_ready.guided = true;
    assert_eq!(JobState::restore(guided_ready), Err(StateError::Guided));

    // A job that is not guided is never with_you.
    let mut plain_with_you = stored(Stage::WithYou);
    plain_with_you.guided = false;
    assert_eq!(JobState::restore(plain_with_you), Err(StateError::Guided));
}

#[test]
fn restore_refuses_an_approval_and_a_guided_stage_the_moves_never_produce() {
    // Skipped from ready with the approval mark clear: a job leaves ready only as an approved job.
    let mut unapproved = stored(Stage::Skipped);
    unapproved.left_for_skipped = Some(Stage::Ready);
    unapproved.approved = false;
    assert_eq!(JobState::restore(unapproved), Err(StateError::Approved));

    // Failed from ready, the same way.
    let mut failed = stored(Stage::Failed);
    failed.left_for_skipped = Some(Stage::Ready);
    assert_eq!(JobState::restore(failed), Err(StateError::Approved));

    // Needs you, left from with you, and skipped: approved is set when with you is left, so it must be set here.
    let mut nested = stored(Stage::Skipped);
    nested.left_for_skipped = Some(Stage::NeedsYou);
    nested.left_for_needs_you = Some(Stage::WithYou);
    nested.guided = true;
    assert_eq!(JobState::restore(nested), Err(StateError::Approved));

    // The same row with the mark is a job you approved, and restore accepts it.
    let mut approved = stored(Stage::Skipped);
    approved.left_for_skipped = Some(Stage::Ready);
    approved.approved = true;
    assert!(JobState::restore(approved).is_ok());

    // A guided job is never submitted by the agent, so it is never in submitting, waiting for a code or filled.
    let mut guided_submitting = stored(Stage::Submitting);
    guided_submitting.guided = true;
    assert_eq!(
        JobState::restore(guided_submitting),
        Err(StateError::Guided)
    );

    let mut guided_filled = stored(Stage::Filled);
    guided_filled.guided = true;
    assert_eq!(JobState::restore(guided_filled), Err(StateError::Guided));

    let mut guided_held = stored(Stage::NeedsYou);
    guided_held.guided = true;
    guided_held.left_for_needs_you = Some(Stage::WaitingCode);
    guided_held.maybe_submitted = true;
    assert_eq!(JobState::restore(guided_held), Err(StateError::Guided));
}

#[test]
fn stage_names_round_trip() {
    for stage in Stage::ALL {
        assert_eq!(Stage::from_name(stage.as_str()), Some(stage));
    }
    assert_eq!(Stage::from_name("nowhere"), None);
    assert_eq!(Stage::ALL.len(), 15);
}

#[test]
fn an_actor_is_you_or_a_named_station_and_never_empty() {
    assert_eq!(Actor::station("you"), None);
    assert_eq!(Actor::station("  "), None);
    assert_eq!(Actor::station("scout").unwrap().as_str(), "scout");
    assert_eq!(Actor::You.as_str(), "you");
}

#[test]
fn restore_refuses_impossible_stored_states() {
    let mut no_left = stored(Stage::NeedsYou);
    no_left.left_for_needs_you = None;
    assert!(matches!(
        JobState::restore(no_left),
        Err(StateError::StageLeft(_))
    ));

    let mut skipped_no_left = stored(Stage::Skipped);
    skipped_no_left.left_for_skipped = None;
    assert!(matches!(
        JobState::restore(skipped_no_left),
        Err(StateError::StageLeft(_))
    ));

    let mut extra_left = stored(Stage::Found);
    extra_left.left_for_saved = Some(Stage::Drafted);
    assert!(matches!(
        JobState::restore(extra_left),
        Err(StateError::StageLeft(_))
    ));

    let mut not_maybe = stored(Stage::Submitting);
    not_maybe.maybe_submitted = false;
    assert_eq!(
        JobState::restore(not_maybe),
        Err(StateError::MaybeSubmitted)
    );

    let mut rounds = stored(Stage::Drafted);
    rounds.review_rounds = 3;
    assert_eq!(JobState::restore(rounds), Err(StateError::ReviewRounds(3)));

    let mut repeated = stored(Stage::Found);
    repeated.overruled = vec![Rule::Title, Rule::Title];
    assert_eq!(
        JobState::restore(repeated),
        Err(StateError::RepeatedRule(Rule::Title))
    );

    let mut from_wrong = stored(Stage::Skipped);
    from_wrong.left_for_skipped = Some(Stage::Submitted);
    assert!(matches!(
        JobState::restore(from_wrong),
        Err(StateError::StageLeft(_))
    ));

    let mut bad_failed = stored(Stage::Failed);
    bad_failed.left_for_skipped = Some(Stage::Filled);
    assert!(matches!(
        JobState::restore(bad_failed),
        Err(StateError::StageLeft(_))
    ));
}

#[test]
fn restore_accepts_a_state_that_a_move_built() {
    let state = go(&fixture(Stage::Drafted), Step::Skip, you(), T0);
    let rebuilt = JobState::restore(state.stored()).unwrap();
    assert_eq!(rebuilt, state);
}

#[test]
fn ac15_the_core_and_the_api_name_the_same_15_stages() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../api/openapi.json");
    let text = std::fs::read_to_string(path).unwrap();
    let api: serde_json::Value = serde_json::from_str(&text).unwrap();
    let names: Vec<&str> = api["components"]["schemas"]["Stage"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    let core: Vec<&str> = Stage::ALL.iter().map(|stage| stage.as_str()).collect();
    assert_eq!(names.len(), 15);
    assert_eq!(core, names);
}

/// Only you take a job back, from any step of its letter, and every other pair leaves the state as it was.
#[test]
fn take_back_is_yours_and_only_from_a_job_whose_letter_is_under_way() {
    for stage in Stage::ALL {
        for by in [you(), station()] {
            let state = fixture(stage);
            let before = state.clone();
            let yours = matches!(by, Actor::You);
            let result = decide(&state, &Action::new(Step::TakeBack, by, "x"), T0);
            match result {
                Ok(change) => {
                    let under_way = matches!(
                        stage,
                        Stage::Shortlisted
                            | Stage::Drafted
                            | Stage::AwaitingApproval
                            | Stage::Ready
                            | Stage::NeedsYou
                    );
                    assert!(yours && under_way, "{stage:?}");
                    assert_eq!(change.to(), Stage::Found);
                    assert_eq!(change.action_name(), "take_back");
                }
                Err(refusal) if yours => assert_eq!(
                    refusal,
                    Refusal::NotFrom {
                        step: Step::TakeBack,
                        stage
                    }
                ),
                Err(refusal) => assert_eq!(
                    refusal,
                    Refusal::NotYou {
                        step: Step::TakeBack
                    }
                ),
            }
            assert_eq!(state, before);
        }
    }
}

/// Apply queue AC3: none of the moves towards a submit is allowed for a queued job.
#[test]
fn a_shortlisted_job_cannot_be_approved_filled_or_submitted() {
    let state = fixture(Stage::Shortlisted);
    for step in [
        Step::Approve,
        Step::StartSubmitting,
        Step::FilledInDryRun,
        Step::YouSubmitted,
    ] {
        for by in [you(), station()] {
            assert!(
                decide(&state, &Action::new(step, by, "x"), T0).is_err(),
                "{step:?}"
            );
        }
    }
}

#[test]
fn take_back_and_send_back_clear_the_approval_and_the_rounds() {
    let mut approved = stored(Stage::Ready);
    approved.approved = true;
    let approved = JobState::restore(approved).expect("a ready job can be approved");
    let back = go(&approved, Step::TakeBack, you(), T0);
    assert_eq!(
        (back.stage(), back.approved(), back.review_rounds()),
        (Stage::Found, false, 0)
    );
    let again = go(&approved, Step::SendBack, you(), T0);
    assert_eq!(
        (again.stage(), again.approved(), again.review_rounds()),
        (Stage::Shortlisted, false, 0)
    );
    let mut failed_twice = stored(Stage::Drafted);
    failed_twice.review_rounds = 2;
    let third = go(
        &JobState::restore(failed_twice).expect("valid"),
        Step::ReviewFindings,
        station(),
        T0,
    );
    assert_eq!(third.stage(), Stage::NeedsYou);
    assert_eq!(
        go(&third, Step::SendBack, you(), T0).stage(),
        Stage::Shortlisted
    );
}

#[test]
fn a_job_that_needs_you_for_another_reason_cannot_be_asked_again_and_one_maybe_sent_stays() {
    let mut other = stored(Stage::NeedsYou);
    other.left_for_needs_you = Some(Stage::Found);
    let other = JobState::restore(other).expect("valid");
    assert!(decide(&other, &Action::new(Step::SendBack, you(), "x"), T0).is_err());
    let mut maybe = stored(Stage::NeedsYou);
    maybe.left_for_needs_you = Some(Stage::Submitting);
    maybe.maybe_submitted = true;
    let maybe = JobState::restore(maybe).expect("valid");
    for step in [Step::SendBack, Step::TakeBack] {
        assert_eq!(
            decide(&maybe, &Action::new(step, you(), "x"), T0),
            Err(Refusal::MaybeSubmitted { step }),
        );
    }
}

#[test]
fn you_start_submitting_marks_maybe_and_only_you_can_do_it() {
    for from in [
        Stage::Shortlisted,
        Stage::Drafted,
        Stage::AwaitingApproval,
        Stage::Ready,
        Stage::NeedsYou,
    ] {
        let next = go(&fixture(from), Step::YouStartSubmitting, you(), T0);
        assert_eq!(next.stage(), Stage::Submitting, "{from:?}");
        assert!(next.maybe_submitted());
        let refused = decide(
            &fixture(from),
            &Action::new(Step::YouStartSubmitting, station(), "test"),
            T0,
        );
        assert_eq!(
            refused,
            Err(Refusal::NotYou {
                step: Step::YouStartSubmitting
            })
        );
    }
}

#[test]
fn a_form_you_submitted_yourself_is_submitted_as_maybe_submitted_and_only_by_you() {
    for from in [
        Stage::Shortlisted,
        Stage::Drafted,
        Stage::AwaitingApproval,
        Stage::Ready,
        Stage::NeedsYou,
    ] {
        let next = go(&fixture(from), Step::YouSubmittedForm, you(), T0);
        assert_eq!(next.stage(), Stage::Submitted, "{from:?}");
        assert!(next.maybe_submitted());
        // What is stored reads back.
        assert_eq!(
            JobState::restore(next.stored()),
            Ok(next.clone()),
            "{from:?}"
        );
        let refused = decide(
            &fixture(from),
            &Action::new(Step::YouSubmittedForm, station(), "test"),
            T0,
        );
        assert_eq!(
            refused,
            Err(Refusal::NotYou {
                step: Step::YouSubmittedForm
            })
        );
    }
}
