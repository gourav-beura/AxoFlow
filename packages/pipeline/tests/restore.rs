//! Restoring skipped and failed jobs (AC2 to AC8), the overruled rules, and the screen that leaves them out.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test builds its fixture and unwraps it; a failed build should fail the test"
)]

use axoflow_pipeline::stage::{Action, Actor, JobState, Refusal, Stage, Step, decide, open};
use axoflow_pipeline::{Criteria, Job, Locations, Profile, Rule, Titles, screen, screen_except};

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

fn approved_job(guided: bool) -> axoflow_pipeline::stage::JobState {
    let state = open(guided, false, T0, station(), "found").into_state();
    let state = go(&state, Step::Shortlist, station(), T0);
    let state = go(&state, Step::DraftWritten, station(), T0);
    let state = go(&state, Step::ReviewPassed, station(), T0);
    go(&state, Step::Approve, you(), T0)
}

#[test]
fn ac2_a_failed_shortlisted_job_and_a_skipped_drafted_job_restore_to_their_stages() {
    let s = open(false, false, T0, station(), "found").into_state();
    let s = go(&s, Step::Shortlist, station(), T0);
    let failed = go(&s, Step::Fail, station(), T0);
    assert_eq!(failed.stage(), Stage::Failed);
    let restored = go(&failed, Step::Restore, you(), T0);
    assert_eq!(restored.stage(), Stage::Shortlisted);

    let d = go(&s, Step::DraftWritten, station(), T0);
    let skipped = go(&d, Step::Skip, you(), T0);
    let restored = go(&skipped, Step::Restore, you(), T0);
    assert_eq!(restored.stage(), Stage::Drafted);
}

#[test]
fn ac3_a_job_skipped_from_ready_filled_or_with_you_returns_to_awaiting_approval() {
    // Skipped from ready
    let ready = approved_job(false);
    let skipped = go(&ready, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );

    // Skipped from filled
    let filled = go(&ready, Step::FilledInDryRun, station(), T0);
    let skipped = go(&filled, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );

    // Skipped from with_you (guided)
    let with_you = approved_job(true);
    assert_eq!(with_you.stage(), Stage::WithYou);
    let skipped = go(&with_you, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );
}

#[test]
fn ac3_a_job_failed_from_ready_returns_to_awaiting_approval() {
    let ready = approved_job(false);
    let failed = go(&ready, Step::Fail, station(), T0);
    assert_eq!(
        go(&failed, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );
}

#[test]
fn ac3_a_job_skipped_from_needs_you_that_had_left_ready_returns_to_awaiting_approval() {
    let ready = approved_job(false);
    let needs = go(&ready, Step::NeedsYou, station(), T0);
    let skipped = go(&needs, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );
}

#[test]
fn ac3_an_approved_job_restored_is_a_plain_awaiting_job_again() {
    let ready = approved_job(false);
    let skipped = go(&ready, Step::Skip, you(), T0);
    let back = go(&skipped, Step::Restore, you(), T0);
    assert!(!back.approved());
    assert_eq!(back.left_for_skipped(), None);
    assert_eq!(back.left_for_needs_you(), None);
    assert_eq!(back.entered_at(), T0);
}

#[test]
fn ac4_a_job_that_may_have_been_submitted_is_not_restored_and_nothing_changes() {
    let ready = approved_job(false);
    let submitting = go(&ready, Step::StartSubmitting, station(), T0);
    let needs = go(&submitting, Step::NeedsYou, station(), T0);
    let skipped = go(&needs, Step::Skip, you(), T0);
    let before = skipped.clone();

    let result = decide(&skipped, &Action::new(Step::Restore, you(), "restore"), T0);
    assert!(matches!(
        result,
        Err(Refusal::MaybeSubmitted {
            step: Step::Restore
        })
    ));
    assert_eq!(skipped, before);
}

#[test]
fn ac5_a_plain_reply_cannot_put_back_a_maybe_submitted_job_and_confirming_it_was_not_sent_can() {
    let ready = approved_job(false);
    let submitting = go(&ready, Step::StartSubmitting, station(), T0);
    let needs = go(&submitting, Step::NeedsYou, station(), T0);

    let plain = decide(&needs, &Action::new(Step::PutBack, you(), "reply"), T0);
    assert!(matches!(
        plain,
        Err(Refusal::MaybeSubmitted {
            step: Step::PutBack
        })
    ));

    let confirmed = go(&needs, Step::NotSent, you(), T0);
    assert_eq!(confirmed.stage(), Stage::Ready);
    assert!(!confirmed.maybe_submitted());

    let skipped = go(&confirmed, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::AwaitingApproval
    );
}

fn blocked_location_job() -> Job {
    Job {
        title: "Software Engineer".into(),
        company: "Acme".into(),
        url: "https://example.com/1".into(),
        location: Some("Paris, France".into()),
        ..Default::default()
    }
}

fn location_criteria() -> Criteria {
    Criteria {
        locations: Some(Locations {
            block: Some(vec!["paris".into()]),
            ..Default::default()
        }),
        ..Default::default()
    }
}

#[test]
fn ac6_an_overruled_location_rule_does_not_stop_the_job_again() {
    let job = blocked_location_job();
    let criteria = location_criteria();
    let profile = Profile::default();

    // Stopped by the location rule first, then restored to found.
    let state = open(false, false, T0, station(), "found").into_state();
    assert_eq!(
        screen(&job, &criteria, &profile, 0.0).rule,
        Some(Rule::Location)
    );
    let skipped = go(&state, Step::Stopped(Rule::Location), station(), T0);
    assert_eq!(skipped.stage(), Stage::Skipped);
    let found = go(&skipped, Step::Restore, you(), T0);
    assert_eq!(found.stage(), Stage::Found);
    assert_eq!(found.overruled(), &[Rule::Location]);

    // Screened with the overruled list, the location rule does not stop it.
    let result = screen_except(&job, &criteria, &profile, 0.0, found.overruled());
    assert_ne!(result.rule, Some(Rule::Location));
    assert!(result.pass);

    // A different rule that fails still stops it.
    let titled = Job {
        title: "Intern".into(),
        ..job.clone()
    };
    let criteria_titles = Criteria {
        titles: Some(Titles {
            exclude: Some(vec!["intern".into()]),
            ..Default::default()
        }),
        ..criteria.clone()
    };
    let result = screen_except(&titled, &criteria_titles, &profile, 0.0, found.overruled());
    assert_eq!(result.rule, Some(Rule::Title));
    assert!(!result.pass);

    // The core refuses to stop it by the location rule again, and still takes a different rule.
    let refused = decide(
        &found,
        &Action::new(Step::Stopped(Rule::Location), station(), "again"),
        T0,
    );
    assert!(matches!(
        refused,
        Err(Refusal::RuleOverruled(Rule::Location))
    ));
    let other = go(&found, Step::Stopped(Rule::Title), station(), T0);
    assert_eq!(other.stage(), Stage::Skipped);
}

#[test]
fn a_job_that_went_back_to_shortlisted_is_not_offered_for_approval_again() {
    // Ready, then a new question: shortlisted. Skipping and restoring it gives shortlisted, not awaiting approval.
    let asked = go(&approved_job(false), Step::NewQuestion, you(), T0);
    assert_eq!(asked.stage(), Stage::Shortlisted);
    let skipped = go(&asked, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::Shortlisted
    );

    // The same job failed and restored, and saved and brought back.
    let failed = go(&asked, Step::Fail, station(), T0);
    assert_eq!(
        go(&failed, Step::Restore, you(), T0).stage(),
        Stage::Shortlisted
    );
    let saved = go(&asked, Step::Save, you(), T0);
    assert_eq!(
        go(&saved, Step::BringBack, you(), T0).stage(),
        Stage::Shortlisted
    );
}

#[test]
fn a_send_back_after_a_dry_run_clears_the_approval() {
    // Ready, dry run filled, dry run off, then sent back: a restore after a skip gives shortlisted.
    let filled = go(&approved_job(false), Step::FilledInDryRun, station(), T0);
    let awaiting = go(&filled, Step::DryRunOff, station(), T0);
    let back = go(&awaiting, Step::SendBack, you(), T0);
    assert_eq!(back.stage(), Stage::Shortlisted);
    let skipped = go(&back, Step::Skip, you(), T0);
    assert_eq!(
        go(&skipped, Step::Restore, you(), T0).stage(),
        Stage::Shortlisted
    );
}

#[test]
fn ac7_a_nested_stage_restores_bring_back_and_put_back_in_turn() {
    let drafted = {
        let s = open(false, false, T0, station(), "found").into_state();
        let s = go(&s, Step::Shortlist, station(), T0);
        go(&s, Step::DraftWritten, station(), T0)
    };
    let needs = go(&drafted, Step::NeedsYou, station(), T0);
    let saved = go(&needs, Step::Save, you(), T0);
    let skipped = go(&saved, Step::Skip, you(), T0);

    let restored = go(&skipped, Step::Restore, you(), T0);
    assert_eq!(restored.stage(), Stage::Saved);
    let back = go(&restored, Step::BringBack, you(), T0);
    assert_eq!(back.stage(), Stage::NeedsYou);
    let put = go(&back, Step::PutBack, you(), T0);
    assert_eq!(put.stage(), Stage::Drafted);
}

#[test]
fn ac8_a_link_you_sent_that_a_rule_stops_goes_to_needs_you_and_the_rule_is_overruled_after_your_reply()
 {
    let state = open(false, true, T0, you(), "sent by you").into_state();
    let stopped = go(&state, Step::Stopped(Rule::Location), station(), T0);
    assert_eq!(stopped.stage(), Stage::NeedsYou);
    assert_eq!(stopped.stopped_by(), Some(Rule::Location));
    assert_eq!(stopped.left_for_needs_you(), Some(Stage::Found));

    let found = go(&stopped, Step::PutBack, you(), T0);
    assert_eq!(found.stage(), Stage::Found);
    assert_eq!(found.overruled(), &[Rule::Location]);
    assert!(matches!(
        decide(
            &found,
            &Action::new(Step::Stopped(Rule::Location), station(), "again"),
            T0
        ),
        Err(Refusal::RuleOverruled(Rule::Location))
    ));
}

#[test]
fn edge_a_job_stopped_by_two_rules_in_turn_lists_each_rule_once() {
    let state = open(false, false, T0, station(), "found").into_state();
    let s = go(&state, Step::Stopped(Rule::Location), station(), T0);
    let s = go(&s, Step::Restore, you(), T0);
    let s = go(&s, Step::Stopped(Rule::Title), station(), T0);
    let s = go(&s, Step::Restore, you(), T0);
    assert_eq!(s.stage(), Stage::Found);
    assert_eq!(s.overruled(), &[Rule::Location, Rule::Title]);
    // Stopped again by a rule already listed, the move is refused and the list does not grow.
    assert!(matches!(
        decide(
            &s,
            &Action::new(Step::Stopped(Rule::Title), station(), "again"),
            T0
        ),
        Err(Refusal::RuleOverruled(Rule::Title))
    ));
    assert_eq!(s.overruled(), &[Rule::Location, Rule::Title]);
}

#[test]
fn edge_the_restored_job_gets_a_full_seven_days() {
    let state = approved_job(false);
    let skipped = go(&state, Step::Skip, you(), T0);
    let restored = go(&skipped, Step::Restore, you(), T0 + 999_999);
    assert_eq!(restored.entered_at(), T0 + 999_999);
}

#[test]
fn edge_the_overruled_list_is_used_only_for_restores_of_the_same_rule_not_the_others() {
    let s = open(false, false, T0, station(), "found").into_state();
    let s = go(&s, Step::Stopped(Rule::Age), station(), T0);
    assert_eq!(s.stopped_by(), Some(Rule::Age));
    assert!(s.overruled().is_empty());
}
