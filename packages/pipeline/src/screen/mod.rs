//! The model-free screen and the checks on the Scout's verdict. Ported from the TypeScript rules.

use alloc::string::String;
mod experience;
mod filters;
mod pattern;
mod prescore;
mod score;
mod text;
mod types;
mod url_key;

pub use experience::required_years;
pub use filters::{hard_filter, refuses_sponsorship};
pub use prescore::{Prescore, Signal, Signals, WEIGHTS, prescore};
pub use score::{
    Action, Confidence, Decision, Dimension, Dimensions, ScoutVerdict, Status, VerdictError,
    confidence, decide, parse_scout_verdict,
};
pub use text::{fold, html_to_text, keyword};
pub use types::{Criteria, Job, Locations, MinSalary, Profile, Salary, Titles};
pub use url_key::url_key;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum By {
    Filter,
    Prescore,
}

impl By {
    pub fn as_str(self) -> &'static str {
        match self {
            By::Filter => "filter",
            By::Prescore => "prescore",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Screening {
    pub pass: bool,
    pub by: By,
    pub reason: String,
    pub score: Option<f64>,
}

/// The model-free screen: hard filters, then the pre-score. `now` is epoch milliseconds.
pub fn screen(job: &Job, criteria: &Criteria, profile: &Profile, now: f64) -> Screening {
    if let Some(reason) = hard_filter(job, criteria, profile, now) {
        return Screening {
            pass: false,
            by: By::Filter,
            reason,
            score: None,
        };
    }
    let result = prescore(job, criteria, profile);
    Screening {
        pass: result.proceed,
        by: By::Prescore,
        reason: result.reason,
        score: Some(result.score),
    }
}
