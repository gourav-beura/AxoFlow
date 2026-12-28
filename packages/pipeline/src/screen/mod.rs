//! The model-free screen and the checks on the Scout's verdict. Ported from the TypeScript rules.

use alloc::string::String;
mod experience;
mod filters;
mod pattern;
mod place;
mod prescore;
mod rule;
mod score;
mod text;
mod types;
mod url_key;

pub use experience::required_years;
pub use filters::{hard_filter, refuses_sponsorship};
pub use place::{complete_place, cut_places, says_remote, states_no_place, wanted_first};
pub(crate) use place::{
    is_country_code, known_place_country, state_code_country, state_name_code, state_name_country,
};
pub use prescore::{Prescore, Signal, Signals, WEIGHTS, prescore};
pub use rule::Rule;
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
    /// The rule that stopped the job. None when the job passes.
    pub rule: Option<Rule>,
    pub reason: String,
    pub score: Option<f64>,
}

/// The model-free screen: hard filters, then the pre-score. `now` is epoch milliseconds.
pub fn screen(job: &Job, criteria: &Criteria, profile: &Profile, now: f64) -> Screening {
    screen_except(job, criteria, profile, now, &[])
}

/// The same screen, with the rules in `overruled` left out: a rule the user restored a job past does not stop it.
pub fn screen_except(
    job: &Job,
    criteria: &Criteria,
    profile: &Profile,
    now: f64,
    overruled: &[Rule],
) -> Screening {
    if let Some(stop) = filters::stop(job, criteria, profile, now, overruled) {
        return Screening {
            pass: false,
            by: By::Filter,
            rule: Some(stop.rule),
            reason: stop.reason,
            score: None,
        };
    }
    let result = prescore(job, criteria, profile);
    let stopped = !overruled.contains(&Rule::PreScore) && !result.proceed;
    Screening {
        pass: !stopped,
        by: By::Prescore,
        rule: stopped.then_some(Rule::PreScore),
        reason: result.reason,
        score: Some(result.score),
    }
}
