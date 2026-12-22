//! Helpers shared by the stage tests.
#![allow(
    dead_code,
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "each test binary uses a different part of these helpers; a failed build should fail the test"
)]

use axoflow_pipeline::stage::{Action, Actor, JobState, Step, decide};

pub const T0: i64 = 1_000;

pub fn you() -> Actor {
    Actor::You
}

pub fn station() -> Actor {
    Actor::station("writer").unwrap()
}

/// Applies one move, and returns the new state.
pub fn go(state: &JobState, step: Step, by: Actor, now: i64) -> JobState {
    decide(state, &Action::new(step, by, "test"), now)
        .expect("the move is allowed")
        .into_state()
}
