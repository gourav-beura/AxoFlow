//! The lease rules: the queues (AC2 and AC3 choose by stage), the expiry table (AC7, AC8, AC9), the start gate for
//! pause and cap (AC11, AC12, AC13), pausing (AC12) and the claim's survival across a move.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    reason = "a test builds its fixture and unwraps it; a failed build should fail the test"
)]

use axoflow_pipeline::claim::{
    ApplyQueue, Expiry, Queue, QueueMove, QueueRequest, StartRefusal, apply_queue, claim_survives,
    may_claim, may_pause, may_start_submitting, on_expiry, queue_move, queue_of,
};
use axoflow_pipeline::stage::{Stage, Step};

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

#[test]
fn where_a_job_stands_with_the_queue_follows_its_stage_and_flags() {
    for stage in Stage::ALL {
        for (held, listed, released) in [
            (true, true, false),
            (true, false, false),
            (true, true, true),
            (false, true, false),
            (false, false, true),
        ] {
            let started = matches!(
                stage,
                Stage::Drafted
                    | Stage::AwaitingApproval
                    | Stage::Ready
                    | Stage::NeedsYou
                    | Stage::Submitting
                    | Stage::WaitingCode
            );
            let expected = match (stage, held, listed) {
                (_, false, _) => ApplyQueue::NotOffered,
                (Stage::Found, true, true) => ApplyQueue::CanAdd,
                (Stage::Shortlisted, true, _) if released => ApplyQueue::Started,
                (Stage::Shortlisted, true, true) => ApplyQueue::Queued,
                (Stage::Shortlisted, true, false) => ApplyQueue::QueuedUnlisted,
                _ if started => ApplyQueue::Started,
                _ => ApplyQueue::NotOffered,
            };
            assert_eq!(
                apply_queue(stage, held, listed, released),
                expected,
                "{stage:?} held {held} listed {listed} released {released}"
            );
        }
    }
    assert_eq!(ApplyQueue::NotOffered.as_str(), "not_offered");
    assert_eq!(ApplyQueue::CanAdd.as_str(), "can_add");
    assert_eq!(ApplyQueue::Queued.as_str(), "queued");
    assert_eq!(ApplyQueue::QueuedUnlisted.as_str(), "queued_unlisted");
    assert_eq!(ApplyQueue::Started.as_str(), "started");
}

#[test]
fn a_press_makes_one_move_releases_does_nothing_when_done_or_is_refused() {
    use QueueRequest::{Add, TakeBack};
    let shortlist = QueueMove::Make(Step::Shortlist);
    let take_back = QueueMove::Make(Step::TakeBack);
    let release = QueueMove::Release;
    let done = QueueMove::AlreadyDone;
    let refused = QueueMove::Refused;
    let cases = [
        (Add, Stage::Found, true, true, false, shortlist),
        (Add, Stage::Found, true, false, false, refused),
        (Add, Stage::Found, false, true, false, refused),
        (Add, Stage::Shortlisted, true, true, false, release),
        (Add, Stage::Shortlisted, true, false, false, release),
        (Add, Stage::Shortlisted, true, true, true, done),
        (Add, Stage::Drafted, true, true, true, done),
        (Add, Stage::Shortlisted, false, true, false, refused),
        (Add, Stage::Skipped, true, true, false, refused),
        (TakeBack, Stage::Shortlisted, true, true, false, take_back),
        (TakeBack, Stage::Shortlisted, true, false, true, take_back),
        (TakeBack, Stage::Shortlisted, false, true, false, refused),
        (TakeBack, Stage::Drafted, true, true, true, take_back),
        (
            TakeBack,
            Stage::AwaitingApproval,
            true,
            true,
            true,
            take_back,
        ),
        (TakeBack, Stage::Ready, true, true, false, take_back),
        (TakeBack, Stage::NeedsYou, true, true, true, take_back),
        (TakeBack, Stage::Found, true, true, false, done),
        (TakeBack, Stage::Found, true, false, false, done),
        (TakeBack, Stage::Submitting, true, true, false, refused),
    ];
    for (request, stage, held, listed, released, expected) in cases {
        assert_eq!(
            queue_move(request, stage, held, listed, released),
            expected,
            "{request:?} {stage:?} held {held} listed {listed} released {released}"
        );
    }
}

#[test]
fn a_held_job_is_claimed_only_when_released_and_being_written_or_reviewed() {
    for stage in Stage::ALL {
        assert_eq!(may_claim(stage, false, false), queue_of(stage).is_some());
        assert!(!may_claim(stage, true, false), "{stage:?}");
        assert_eq!(
            may_claim(stage, true, true),
            matches!(stage, Stage::Shortlisted | Stage::Drafted),
            "{stage:?}"
        );
    }
}

#[test]
fn a_form_you_took_over_blocks_until_nothing_was_sent() {
    use axoflow_pipeline::claim::{TakenOver, may_take_over};
    use axoflow_pipeline::stage::Stage;
    for state in [TakenOver::Open, TakenOver::Asked, TakenOver::Submitted] {
        assert!(state.blocks(), "{state:?}");
        assert_eq!(TakenOver::from_name(state.as_str()), Some(state));
    }
    assert!(!TakenOver::NotSubmitted.blocks());
    for stage in Stage::ALL {
        let open = matches!(
            stage,
            Stage::Shortlisted
                | Stage::Drafted
                | Stage::AwaitingApproval
                | Stage::Ready
                | Stage::NeedsYou
                | Stage::Submitting
                | Stage::WaitingCode
        );
        assert_eq!(may_take_over(stage, true, None), open, "{stage:?}");
        assert!(!may_take_over(stage, false, None), "{stage:?}");
        assert!(!may_take_over(stage, true, Some(TakenOver::Submitted)));
    }
}
