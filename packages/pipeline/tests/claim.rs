//! The lease rules: the queues (AC2 and AC3 choose by stage), the expiry table (AC7, AC8, AC9), the start gate for
//! pause and cap (AC11, AC12, AC13), pausing (AC12) and the claim's survival across a move.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    reason = "a test builds its fixture and unwraps it; a failed build should fail the test"
)]

use axoflow_pipeline::claim::{
    Expiry, Queue, StartRefusal, claim_survives, may_pause, may_start_submitting, on_expiry,
    queue_of,
};
use axoflow_pipeline::stage::Stage;

#[test]
fn each_queue_hands_out_its_stages_and_waiting_code_is_not_handed_out() {
    assert_eq!(
        Queue::Prepare.stages(),
        &[Stage::Found, Stage::Shortlisted, Stage::Drafted]
    );
    assert_eq!(Queue::Apply.stages(), &[Stage::Ready]);
    assert_eq!(queue_of(Stage::Found), Some(Queue::Prepare));
    assert_eq!(queue_of(Stage::Drafted), Some(Queue::Prepare));
    assert_eq!(queue_of(Stage::Ready), Some(Queue::Apply));
    assert_eq!(queue_of(Stage::WaitingCode), None);
    assert_eq!(queue_of(Stage::Submitting), None);
    assert_eq!(queue_of(Stage::AwaitingApproval), None);
}

#[test]
fn queue_names_round_trip_and_unknown_names_are_refused() {
    assert_eq!(Queue::from_name("prepare"), Some(Queue::Prepare));
    assert_eq!(Queue::from_name("apply"), Some(Queue::Apply));
    assert_eq!(Queue::from_name("Prepare"), None);
    assert_eq!(Queue::from_name(""), None);
    assert_eq!(Queue::Apply.as_str(), "apply");
}

#[test]
fn an_expiry_before_submit_makes_the_job_available_twice_then_sends_it_to_you() {
    for stage in [
        Stage::Found,
        Stage::Shortlisted,
        Stage::Drafted,
        Stage::Ready,
    ] {
        assert_eq!(on_expiry(stage, 1), Expiry::Available, "{stage:?} first");
        assert_eq!(on_expiry(stage, 2), Expiry::Available, "{stage:?} second");
        assert_eq!(
            on_expiry(stage, 3),
            Expiry::NeedsYou {
                maybe_submitted: false
            },
            "{stage:?} third"
        );
    }
}

#[test]
fn an_expiry_during_a_submit_goes_to_you_at_once_and_is_marked_maybe_submitted() {
    for stage in [Stage::Submitting, Stage::WaitingCode] {
        assert_eq!(
            on_expiry(stage, 1),
            Expiry::NeedsYou {
                maybe_submitted: true
            }
        );
    }
}

#[test]
fn starts_are_refused_while_paused_or_at_the_cap() {
    assert_eq!(
        may_start_submitting(false, false, 2, 0),
        Ok(()),
        "one start of two"
    );
    assert_eq!(
        may_start_submitting(false, false, 2, 1),
        Ok(()),
        "the last place"
    );
    assert_eq!(
        may_start_submitting(false, false, 2, 2),
        Err(StartRefusal::CapReached)
    );
    assert_eq!(
        may_start_submitting(false, false, 0, 0),
        Err(StartRefusal::CapReached),
        "a cap of 0 starts nothing"
    );
    assert_eq!(
        may_start_submitting(false, false, 2, 5),
        Err(StartRefusal::CapReached),
        "a cap lowered below today's count is reached"
    );
    assert_eq!(
        may_start_submitting(true, false, 60, 0),
        Err(StartRefusal::PausedAll)
    );
    assert_eq!(
        may_start_submitting(false, true, 60, 0),
        Err(StartRefusal::PausedJob)
    );
}

#[test]
fn a_job_in_a_submit_stage_cannot_be_paused() {
    assert!(may_pause(Stage::Ready));
    assert!(may_pause(Stage::Found));
    assert!(!may_pause(Stage::Submitting));
    assert!(!may_pause(Stage::WaitingCode));
}

#[test]
fn a_claim_survives_only_a_move_into_a_submit_stage() {
    assert!(claim_survives(Stage::Submitting));
    assert!(claim_survives(Stage::WaitingCode));
    assert!(!claim_survives(Stage::Shortlisted));
    assert!(!claim_survives(Stage::AwaitingApproval));
    assert!(!claim_survives(Stage::Submitted));
    assert!(!claim_survives(Stage::NeedsYou));
}
