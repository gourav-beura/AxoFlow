//! The cost of a model call (AC10): whole billionths of a dollar, summed over attempts, and none rather than zero.

#![allow(
    clippy::unwrap_used,
    reason = "a test unwraps its setup and fails if the setup is wrong"
)]

use axoflow_pipeline::model_call::{Attempt, ModelCall, Outcome, Tokens, batch_cost_nanodollars};

fn tokens(input: u64, output: u64, cache_read: u64, cache_write: u64) -> Tokens {
    Tokens {
        input,
        output,
        cache_read,
        cache_write,
    }
}

fn call(attempts: &[(&str, Option<Tokens>)]) -> ModelCall {
    ModelCall {
        task: "a-task",
        asked_model: "claude-opus-5-6".to_string(),
        served_model: None,
        attempts: attempts
            .iter()
            .map(|(model, tokens)| Attempt {
                model: (*model).to_string(),
                tokens: *tokens,
            })
            .collect(),
        input: String::new(),
        output: None,
        outcome: Outcome::Ok,
        batch: false,
        request_id: None,
        instruction_version: Some(1),
        tags: &["a-tag"],
    }
}

#[test]
fn each_model_of_the_table_has_its_price() {
    // A million tokens of each kind, so the expected figure is the sum of the table's four prices in dollars.
    let each = tokens(1_000_000, 1_000_000, 1_000_000, 1_000_000);
    for (model, nanodollars) in [
        ("claude-opus-5-6", 29_200_000_000),
        ("claude-opus-5-5", 29_200_000_000),
        ("claude-opus-5", 36_750_000_000),
        ("claude-opus-4-8", 36_750_000_000),
        ("claude-sonnet-5-6", 14_600_000_000),
        ("claude-sonnet-5-5", 14_600_000_000),
        ("claude-sonnet-5", 14_700_000_000),
    ] {
        let cost = call(&[(model, Some(each))]).cost_nanodollars();
        assert_eq!(cost, Some(nanodollars), "{model}");
    }
}

#[test]
fn the_examples_of_the_spec_are_exact() {
    let used = Some(tokens(10_000, 2_000, 0, 0));
    let opus = call(&[("claude-opus-5-6", used)]);
    assert_eq!(opus.cost_nanodollars(), Some(80_000_000));
    let sonnet = call(&[("claude-sonnet-5-6", used)]);
    assert_eq!(sonnet.cost_nanodollars(), Some(40_000_000));
}

#[test]
fn attempts_are_summed_each_at_its_own_price() {
    let two = call(&[
        ("claude-opus-5-6", Some(tokens(1_000, 0, 5, 0))),
        ("claude-opus-4-8", Some(tokens(1_000, 10, 0, 4))),
    ]);
    assert_eq!(two.tokens(), Some(tokens(2_000, 10, 5, 4)));
    let first = 1_000 * 4_000 + 5 * 200;
    let second = 1_000 * 5_000 + 10 * 25_000 + 4 * 6_250;
    assert_eq!(two.cost_nanodollars(), Some(first + second));
}

#[test]
fn what_is_not_known_gives_no_cost_and_never_zero() {
    let used = Some(tokens(1, 1, 0, 0));
    let none = call(&[]);
    assert_eq!((none.tokens(), none.cost_nanodollars()), (None, None));
    let unknown_model = call(&[("claude-opus-5-6", used), ("claude-next", used)]);
    assert_eq!(unknown_model.cost_nanodollars(), None);
    assert_eq!(unknown_model.tokens(), Some(tokens(2, 2, 0, 0)));
    let unknown_tokens = call(&[("claude-opus-5-6", used), ("claude-opus-5-6", None)]);
    assert_eq!(
        (unknown_tokens.tokens(), unknown_tokens.cost_nanodollars()),
        (None, None)
    );
}

#[test]
fn negative_counts_are_unknown_and_sums_do_not_overflow() {
    assert_eq!(Tokens::from_reported(1, -1, 0, 0), None);
    assert_eq!(Tokens::from_reported(1, 2, 3, 4), Some(tokens(1, 2, 3, 4)));
    let huge = Some(tokens(u64::MAX, 0, 0, 0));
    let summed = call(&[("claude-opus-5-6", huge), ("claude-opus-5-6", huge)]);
    assert_eq!(summed.tokens(), None);
    assert_eq!(summed.cost_nanodollars(), None);
    let one = call(&[("claude-opus-5-6", huge)]);
    assert_eq!(one.tokens().unwrap().input, u64::MAX);
    assert_eq!(one.cost_nanodollars(), None);
}

/// AC7: a batch call costs half of the same call's normal cost, cache reads and writes included.
#[test]
fn a_batch_call_costs_half_of_the_same_call() {
    let used = tokens(1_000_000, 1_000_000, 1_000_000, 1_000_000);
    for model in [
        "claude-opus-5-6",
        "claude-opus-5",
        "claude-sonnet-5-6",
        "claude-sonnet-5",
    ] {
        let normal = call(&[(model, Some(used))]);
        let mut batched = normal.clone();
        batched.batch = true;
        let half = normal.cost_nanodollars().unwrap() / 2;
        assert_eq!(batched.cost_nanodollars(), Some(half), "{model}");
        assert_eq!(batch_cost_nanodollars(model, used), Some(half), "{model}");
    }
    assert_eq!(batch_cost_nanodollars("claude-other", used), None);
}
