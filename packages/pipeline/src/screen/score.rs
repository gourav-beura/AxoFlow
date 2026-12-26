use alloc::{
    format,
    string::{String, ToString},
    vec::Vec,
};
use serde::Deserialize;
use serde_json::Value;

use super::prescore::fmt_num;
use super::text::js_trim;

/// Checks the Scout's verdict and turns it into an action. The bands are career-ops'.
pub const APPLY_MIN: f64 = 4.0;
pub const MAYBE_MIN: f64 = 3.0;
pub const DIMENSIONS: [&str; 5] = ["cvMatch", "direction", "pay", "culture", "redFlags"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Supported,
    Partial,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Dimension {
    pub status: Status,
    /// The Scout's note on this dimension. Optional, and kept as the TypeScript did.
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Dimensions {
    pub cv_match: Dimension,
    pub direction: Dimension,
    pub pay: Dimension,
    pub culture: Dimension,
    pub red_flags: Dimension,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScoutVerdict {
    pub score: f64,
    pub dimensions: Dimensions,
    pub hard_stops: Vec<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerdictError(String);

impl core::fmt::Display for VerdictError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "invalid Scout verdict: {}", self.0)
    }
}

impl core::error::Error for VerdictError {}

fn fail<T>(what: impl Into<String>) -> Result<T, VerdictError> {
    Err(VerdictError(what.into()))
}

/// Reads the Scout's reply. A reply that is not a verdict is an error, never a panic.
/// Extra fields are ignored, and a dimension may leave out its note.
pub fn parse_scout_verdict(reply: &str) -> Result<ScoutVerdict, VerdictError> {
    let value: Value = match serde_json::from_str(reply) {
        Ok(value) => value,
        Err(error) => return fail(format!("not JSON ({error})")),
    };
    let score = value.get("score").and_then(Value::as_f64);
    match score {
        Some(score) if (1.0..=5.0).contains(&score) => {}
        _ => return fail("score must be 1 to 5"),
    }
    for name in DIMENSIONS {
        let status = value
            .get("dimensions")
            .and_then(|dims| dims.get(name))
            .and_then(|dim| dim.get("status"));
        if !status
            .and_then(Value::as_str)
            .is_some_and(|s| matches!(s, "supported" | "partial" | "unknown"))
        {
            return fail(format!("{name} needs a status"));
        }
        let note = value
            .get("dimensions")
            .and_then(|dims| dims.get(name))
            .and_then(|dim| dim.get("note"));
        if note.is_some_and(|note| !note.is_null() && !note.is_string()) {
            return fail(format!("{name} note must be a string"));
        }
    }
    let stops = value.get("hardStops").and_then(Value::as_array);
    if !stops.is_some_and(|stops| stops.iter().all(Value::is_string)) {
        return fail("hardStops must be a list of strings");
    }
    let reason = value.get("reason").and_then(Value::as_str);
    if !reason.is_some_and(|reason| !js_trim(reason).is_empty()) {
        return fail("reason is required");
    }

    // The checks above cover every field this reads, but a failure here is still an error, not a panic.
    let dimension = |name: &str| -> Result<Dimension, VerdictError> {
        serde_json::from_value(value["dimensions"][name].clone())
            .map_err(|error| VerdictError(format!("{name} is malformed ({error})")))
    };
    Ok(ScoutVerdict {
        score: score.unwrap_or_default(),
        dimensions: Dimensions {
            cv_match: dimension("cvMatch")?,
            direction: dimension("direction")?,
            pay: dimension("pay")?,
            culture: dimension("culture")?,
            red_flags: dimension("redFlags")?,
        },
        hard_stops: stops
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
        reason: reason.unwrap_or_default().to_string(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Confidence {
    Low,
    Medium,
    High,
}

/// How well the evidence supports the score. Worked out here rather than asked of the model.
pub fn confidence(verdict: &ScoutVerdict) -> Confidence {
    let dims = &verdict.dimensions;
    let all = [
        &dims.cv_match,
        &dims.direction,
        &dims.pay,
        &dims.culture,
        &dims.red_flags,
    ];
    if dims.cv_match.status == Status::Unknown || dims.direction.status == Status::Unknown {
        return Confidence::Low;
    }
    if all
        .iter()
        .filter(|dim| dim.status == Status::Unknown)
        .count()
        >= 2
    {
        return Confidence::Low;
    }
    if all.iter().all(|dim| dim.status == Status::Supported) {
        Confidence::High
    } else {
        Confidence::Medium
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Shortlist,
    Ask,
    Skip,
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Action::Shortlist => "shortlist",
            Action::Ask => "ask",
            Action::Skip => "skip",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub action: Action,
    pub reason: String,
}

/// `sent_by_user` is for a link the user shared: it is never dropped silently.
pub fn decide(verdict: &ScoutVerdict, sent_by_user: bool) -> Decision {
    let because = |action: Action, reason: String| Decision { action, reason };
    if !verdict.hard_stops.is_empty() {
        let action = if sent_by_user {
            Action::Ask
        } else {
            Action::Skip
        };
        return because(action, verdict.hard_stops.join("; "));
    }
    if sent_by_user {
        return because(Action::Shortlist, verdict.reason.clone());
    }
    if verdict.score < MAYBE_MIN {
        return because(Action::Skip, verdict.reason.clone());
    }
    if verdict.score < APPLY_MIN {
        return because(
            Action::Ask,
            format!(
                "borderline at {}: {}",
                fmt_num(verdict.score),
                verdict.reason
            ),
        );
    }
    if confidence(verdict) == Confidence::Low {
        return because(
            Action::Ask,
            format!("scores well on thin evidence: {}", verdict.reason),
        );
    }
    because(Action::Shortlist, verdict.reason.clone())
}
