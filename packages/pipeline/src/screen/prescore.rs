use super::experience::required_years;
use super::text::{first_match, fold, html_to_text, keyword};
use super::types::{Criteria, Job, Profile};
use alloc::{
    format,
    string::{String, ToString},
    vec::Vec,
};

/// Whole percentages, so a score is an exact number of hundredths and never a rounding accident.
pub const WEIGHTS: Weights = Weights {
    title: 35,
    skills: 35,
    experience: 10,
    pay: 20,
};
pub const DEFAULT_THRESHOLD: f64 = 3.0;
/// A signal with no evidence counts in the job's favor.
pub const UNKNOWN_SCORE: i64 = 4;

#[derive(Debug, Clone, Copy)]
pub struct Weights {
    pub title: i64,
    pub skills: i64,
    pub experience: i64,
    pub pay: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Signal {
    pub score: i64,
    pub known: bool,
    pub note: String,
}

impl Signal {
    fn unknown(note: &str) -> Self {
        Self {
            score: UNKNOWN_SCORE,
            known: false,
            note: note.into(),
        }
    }

    fn known(score: i64, note: String) -> Self {
        Self {
            score,
            known: true,
            note,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Signals {
    pub title: Signal,
    pub skills: Signal,
    pub experience: Signal,
    pub pay: Signal,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Prescore {
    pub score: f64,
    pub proceed: bool,
    pub reason: String,
    pub signals: Signals,
}

const GENERIC: [&str; 13] = [
    "engineer",
    "developer",
    "manager",
    "specialist",
    "analyst",
    "senior",
    "staff",
    "lead",
    "principal",
    "junior",
    "of",
    "and",
    "the",
];

/// Rounds down to a whole number without the standard library's `f64::floor`. The cast truncates toward zero and
/// saturates at the limits of `i64` (NaN gives 0), so a value below its truncated whole part steps down one.
/// The step uses a saturating subtraction: a very large negative value already sits at the lowest `i64`.
fn floor_to_i64(value: f64) -> i64 {
    let whole = value as i64;
    if (whole as f64) > value {
        whole.saturating_sub(1)
    } else {
        whole
    }
}

/// Words of a title or role, lowercased. Generic words such as "engineer" do not count.
fn words(text: &str) -> Vec<String> {
    fold(text)
        .split(|ch: char| {
            !(ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '+' || ch == '#')
        })
        .filter(|word| !word.is_empty() && !GENERIC.contains(word))
        .map(str::to_string)
        .collect()
}

fn title_signal(job: &Job, criteria: &Criteria) -> Signal {
    let titles = criteria.titles.clone().unwrap_or_default();
    let targets = titles.targets.unwrap_or_default();
    let adjacent = titles.adjacent.unwrap_or_default();
    if targets.is_empty() && adjacent.is_empty() {
        return Signal::unknown("no target roles set");
    }
    if let Some(target) = first_match(Some(targets.as_slice()), &job.title) {
        return Signal::known(5, format!("matches target role \"{target}\""));
    }
    if let Some(near) = first_match(Some(adjacent.as_slice()), &job.title) {
        return Signal::known(4, format!("matches adjacent role \"{near}\""));
    }
    let wanted: Vec<String> = targets
        .iter()
        .chain(&adjacent)
        .flat_map(|term| words(term))
        .collect();
    if words(&job.title).iter().any(|word| wanted.contains(word)) {
        Signal::known(3, "title partly overlaps the target roles".into())
    } else {
        Signal::known(1, "title matches no target role".into())
    }
}

fn skills_signal(text: &str, profile: &Profile) -> Signal {
    let skills = profile.skills.as_deref().unwrap_or_default();
    if skills.is_empty() || text.is_empty() {
        return Signal::unknown("no skills or no description to compare");
    }
    let found = skills.iter().filter(|skill| keyword(skill)(text)).count() as i64;
    let score = match found {
        5.. => 5,
        3..=4 => 4,
        _ => found + 1,
    };
    Signal::known(score, format!("posting names {found} of your skills"))
}

fn experience_signal(text: &str, profile: &Profile) -> Signal {
    let required = if text.is_empty() {
        None
    } else {
        required_years(text)
    };
    let (Some(required), Some(years)) = (required, profile.years) else {
        return Signal::unknown("years not comparable");
    };
    let over = f64::from(required) - years;
    let stretch = profile.stretch_years.unwrap_or(1.0);
    let score = if over <= 0.0 {
        5
    } else if over <= stretch {
        4
    } else if over <= stretch + 2.0 {
        2
    } else {
        1
    };
    Signal::known(
        score,
        format!("requires {required}+ years, you have {}", fmt_num(years)),
    )
}

fn pay_signal(job: &Job, criteria: &Criteria) -> Signal {
    let Some(floor) = criteria
        .min_salary
        .as_ref()
        .filter(|floor| floor.amount != 0.0)
    else {
        return Signal::unknown("pay not comparable");
    };
    let Some(salary) = job.salary.as_ref() else {
        return Signal::unknown("pay not comparable");
    };
    let top = salary.max.or(salary.min).filter(|top| *top != 0.0);
    let same_currency = salary.currency.as_deref() == Some(floor.currency.as_str());
    let Some(top) = top.filter(|_| same_currency) else {
        return Signal::unknown("pay not comparable");
    };
    let score = if top >= floor.amount {
        5
    } else if top >= floor.amount * 0.9 {
        3
    } else {
        1
    };
    Signal::known(
        score,
        format!(
            "top of pay range is {} {}, your floor is {}",
            fmt_num(top),
            floor.currency,
            fmt_num(floor.amount)
        ),
    )
}

/// A model-free estimate of fit, to keep obvious mismatches away from the Scout.
pub fn prescore(job: &Job, criteria: &Criteria, profile: &Profile) -> Prescore {
    let text = html_to_text(job.description.as_deref().unwrap_or(""));
    let signals = Signals {
        title: title_signal(job, criteria),
        skills: skills_signal(&text, profile),
        experience: experience_signal(&text, profile),
        pay: pay_signal(job, criteria),
    };
    let weighted = [
        (WEIGHTS.title, "title", &signals.title),
        (WEIGHTS.skills, "skills", &signals.skills),
        (WEIGHTS.experience, "experience", &signals.experience),
        (WEIGHTS.pay, "pay", &signals.pay),
    ];
    let hundredths: i64 = weighted
        .iter()
        .map(|(weight, _, signal)| weight * signal.score)
        .sum();
    let score = hundredths as f64 / 100.0;
    let result = |proceed: bool, reason: String| Prescore {
        score,
        proceed,
        reason,
        signals: signals.clone(),
    };

    // Math.round, so a threshold such as 3.005 rounds the same way as before.
    let threshold =
        floor_to_i64((criteria.prescore_threshold.unwrap_or(DEFAULT_THRESHOLD) * 100.0) + 0.5);
    if hundredths >= threshold {
        return result(true, "score meets the threshold".into());
    }

    let mut against: Vec<_> = weighted
        .iter()
        .filter(|(_, _, signal)| signal.known && signal.score < UNKNOWN_SCORE)
        .collect();
    // Largest weighted shortfall first. The sort is stable, so ties keep title, skills, experience, pay.
    against.sort_by_key(|(weight, _, signal)| core::cmp::Reverse(weight * (5 - signal.score)));
    let Some((_, name, worst)) = against.first() else {
        return result(true, "nothing counts against it".into());
    };
    if against.len() == 1 && *name == "pay" {
        return result(true, "pay alone never rejects".into());
    }
    result(false, worst.note.clone())
}

/// Whole numbers print without a decimal point, as JavaScript printed them.
pub(crate) fn fmt_num(value: f64) -> String {
    format!("{value}")
}

#[cfg(test)]
mod tests {
    use super::floor_to_i64;

    #[test]
    fn floors_toward_negative_infinity_and_saturates() {
        assert_eq!(floor_to_i64(435.7), 435);
        assert_eq!(floor_to_i64(-0.5), -1);
        assert_eq!(floor_to_i64(-100.2), -101);
        assert_eq!(floor_to_i64(-100.0), -100);
        assert_eq!(floor_to_i64(-1e300), i64::MIN);
        assert_eq!(floor_to_i64(1e300), i64::MAX);
    }
}
