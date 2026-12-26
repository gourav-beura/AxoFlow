//! One call to a model, as it is recorded: what was asked, the tokens each attempt used, what it cost and how it ended.
//! Plain types with no clock: the app takes the times, and an adapter sends the record.
//!
//! A cost is a whole number of billionths of a US dollar, from the prices published on 2026-12-25. A model that is not
//! in the table, or a token count that is not known, gives no cost rather than zero.

use alloc::{string::String, vec::Vec};

/// The tokens of one attempt, or of several added up.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Tokens {
    /// Input that was neither read from nor written to the cache.
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
}

impl Tokens {
    /// The counts as a service reports them. None when any is negative, because then none of them can be trusted.
    pub fn from_reported(
        input: i64,
        output: i64,
        cache_read: i64,
        cache_write: i64,
    ) -> Option<Tokens> {
        Some(Tokens {
            input: u64::try_from(input).ok()?,
            output: u64::try_from(output).ok()?,
            cache_read: u64::try_from(cache_read).ok()?,
            cache_write: u64::try_from(cache_write).ok()?,
        })
    }

    fn checked_add(self, other: Tokens) -> Option<Tokens> {
        Some(Tokens {
            input: self.input.checked_add(other.input)?,
            output: self.output.checked_add(other.output)?,
            cache_read: self.cache_read.checked_add(other.cache_read)?,
            cache_write: self.cache_write.checked_add(other.cache_write)?,
        })
    }
}

/// One model's work within a call. `tokens` is None when the service's report could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Attempt {
    pub model: String,
    pub tokens: Option<Tokens>,
}

/// How a call ended. The text of an error is fixed in the code, so no words of the service can be in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Ok,
    Error(&'static str),
}

/// The status of a call that was left before it ended.
pub const CANCELLED: &str = "cancelled";

/// One call to a model. `input` and `output` are what may be recorded: the caller removes what may not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModelCall {
    /// The name of the task, such as `read-resume`.
    pub task: &'static str,
    /// The model that was asked for. Empty when no model is called.
    pub asked_model: String,
    /// The model that answered, when the service said.
    pub served_model: Option<String>,
    /// Empty when the service reported no usage.
    pub attempts: Vec<Attempt>,
    pub input: String,
    pub output: Option<String>,
    pub outcome: Outcome,
    /// Whether the call was made in a batch, which costs half.
    pub batch: bool,
    /// The service's ID of the request.
    pub request_id: Option<String>,
    /// The version of the instruction that was sent, from 1. None when no model is called.
    pub instruction_version: Option<u32>,
    /// What the call is for, in words fixed in the code.
    pub tags: &'static [&'static str],
}

impl ModelCall {
    /// The tokens of all the attempts. None when there are none, or when one is not known or the sum does not fit.
    pub fn tokens(&self) -> Option<Tokens> {
        if self.attempts.is_empty() {
            return None;
        }
        self.attempts
            .iter()
            .try_fold(Tokens::default(), |sum, attempt| {
                sum.checked_add(attempt.tokens?)
            })
    }

    /// The cost in billionths of a dollar: each attempt at its own model's price. None when any part of it is not known.
    pub fn cost_nanodollars(&self) -> Option<u64> {
        if self.attempts.is_empty() {
            return None;
        }
        self.attempts.iter().try_fold(0u64, |sum, attempt| {
            let price = price_of(&attempt.model)?;
            let price = if self.batch { price.batch() } else { price };
            sum.checked_add(price.cost(attempt.tokens?)?)
        })
    }
}

/// The price of one token of each kind, in billionths of a dollar. It equals the price per million tokens in
/// thousandths of a dollar, so $4 per million tokens is 4,000.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Price {
    input: u64,
    cache_write: u64,
    cache_read: u64,
    output: u64,
}

impl Price {
    const fn new(input: u64, cache_write: u64, cache_read: u64, output: u64) -> Price {
        Price {
            input,
            cache_write,
            cache_read,
            output,
        }
    }

    /// The Message Batches API costs half, cache reads and writes included. Every published price is even.
    fn batch(self) -> Price {
        Price::new(
            self.input / 2,
            self.cache_write / 2,
            self.cache_read / 2,
            self.output / 2,
        )
    }

    fn cost(self, tokens: Tokens) -> Option<u64> {
        let input = tokens.input.checked_mul(self.input)?;
        let cache_write = tokens.cache_write.checked_mul(self.cache_write)?;
        let cache_read = tokens.cache_read.checked_mul(self.cache_read)?;
        let output = tokens.output.checked_mul(self.output)?;
        input
            .checked_add(cache_write)?
            .checked_add(cache_read)?
            .checked_add(output)
    }
}

/// What these tokens cost in a batch, in billionths of a dollar. None for a model that is not in the table.
pub fn batch_cost_nanodollars(model: &str, tokens: Tokens) -> Option<u64> {
    price_of(model)?.batch().cost(tokens)
}

/// What these tokens cost outside a batch, in billionths of a dollar. None for a model that is not in the table.
pub fn cost_nanodollars(model: &str, tokens: Tokens) -> Option<u64> {
    price_of(model)?.cost(tokens)
}

/// The published prices. The cache write is the 5-minute one.
fn price_of(model: &str) -> Option<Price> {
    Some(match model {
        "claude-opus-5-6" | "claude-opus-5-5" => Price::new(4_000, 5_000, 200, 20_000),
        "claude-opus-5" | "claude-opus-4-8" => Price::new(5_000, 6_250, 500, 25_000),
        "claude-sonnet-5-6" | "claude-sonnet-5-5" => Price::new(2_000, 2_500, 100, 10_000),
        "claude-sonnet-5" => Price::new(2_000, 2_500, 200, 10_000),
        _ => return None,
    })
}
