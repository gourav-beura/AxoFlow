use alloc::{format, string::String, vec::Vec};
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;

use super::experience::required_years;
use super::place::{self, Verdict};
use super::rule::Rule;
use super::text::{first_match, fold, html_to_text};
use super::types::{Criteria, Job, Profile};

static SPONSORSHIP_REFUSALS: Lazy<Vec<Regex>> = Lazy::new(|| {
    [
        r"(?-u:\b)(?:not|unable to|cannot|can ?not|won't|will not|don't|do not|doesn't|does not)(?-u:\b)(?: (?:currently|be able to|able to|in a position to))*\s+(?:sponsor(?-u:\b)|(?:offer|provide|support|include)(?-u:\b)[^.]{0,30}(?-u:\b)sponsorship)",
        r"(?-u:\b)sponsorship (?:is |will )?(?:not (?:be )?(?:available|offered|provided)|unavailable)",
        r"(?-u:\b)not eligible for (?:visa |immigration |employment )?sponsorship",
        r"(?-u:\b)without (?:the need for |requiring |needing |need for )?(?:current or future )?(?:visa |immigration |employment |employer |company )?sponsorship",
    ]
    .iter()
    .map(|pattern| compile(pattern))
    .collect()
});

/// True when the posting says it will not sponsor a visa.
pub fn refuses_sponsorship(description: &str) -> bool {
    let text = fold(&html_to_text(description));
    SPONSORSHIP_REFUSALS
        .iter()
        .any(|pattern| pattern.is_match(&text))
}

/// A rule that stops a posting, with the reason a person can read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Stop {
    pub(super) rule: Rule,
    pub(super) reason: String,
}

/// The reason a posting is ruled out, or None. Only stated facts rule a job out:
/// a missing location, date, salary or description never does.
pub fn hard_filter(job: &Job, criteria: &Criteria, profile: &Profile, now: f64) -> Option<String> {
    stop(job, criteria, profile, now, &[]).map(|stop| stop.reason)
}

/// A company name as an exclusion compares it: its letters and digits only, so "Palo Alto Networks" is the board
/// `paloaltonetworks`.
fn bare_name(name: &str) -> String {
    fold(name)
        .chars()
        .filter(|ch| ch.is_alphanumeric())
        .collect()
}

/// The first hard filter that rules the posting out. The rules in `overruled` are not applied.
pub(super) fn stop(
    job: &Job,
    criteria: &Criteria,
    profile: &Profile,
    now: f64,
    overruled: &[Rule],
) -> Option<Stop> {
    let applies = |rule: Rule| !overruled.contains(&rule);
    let stopped = |rule: Rule, reason: String| Some(Stop { rule, reason });

    // A company is named by its board's web name and by the name the board sent, when it sent one: an exclusion of
    // either one leaves the posting out.
    let names: Vec<String> = [Some(job.company.as_str()), job.company_name.as_deref()]
        .into_iter()
        .flatten()
        .map(bare_name)
        .filter(|name| !name.is_empty())
        .collect();
    let excluded_company = applies(Rule::Company)
        && criteria
            .exclude_companies
            .iter()
            .flatten()
            .any(|excluded| names.contains(&bare_name(excluded)));
    if excluded_company {
        return stopped(Rule::Company, "excluded company".into());
    }

    let titles = criteria.titles.clone().unwrap_or_default();
    if applies(Rule::Title) {
        if let Some(word) = first_match(titles.exclude.as_deref(), &job.title) {
            return stopped(Rule::Title, format!("title has excluded word \"{word}\""));
        }
        let include = titles.include.unwrap_or_default();
        if !include.is_empty() && first_match(Some(include.as_slice()), &job.title).is_none() {
            return stopped(Rule::Title, "title has none of the wanted words".into());
        }
    }

    if applies(Rule::Location)
        && let Some(locations) = &criteria.locations
    {
        match place::judge(job.location.as_deref().unwrap_or(""), locations) {
            Verdict::Passes => {}
            Verdict::Excluded(word) => {
                return stopped(Rule::Location, format!("location blocked: {word}"));
            }
            Verdict::NotWanted => {
                return stopped(Rule::Location, "location not in the allowed list".into());
            }
        }
    }

    if let (true, Some(max_days), Some(posted)) =
        (applies(Rule::Age), criteria.max_age_days, job.posted_at)
        && max_days != 0.0
        && posted != 0.0
        && now - posted > max_days * 86_400_000.0
    {
        return stopped(Rule::Age, format!("posted more than {max_days} days ago"));
    }

    if let Some(description) = job.description.as_deref().filter(|text| !text.is_empty()) {
        if applies(Rule::Sponsorship)
            && profile.needs_sponsorship == Some(true)
            && refuses_sponsorship(description)
        {
            return stopped(Rule::Sponsorship, "no visa sponsorship".into());
        }
        if applies(Rule::Experience)
            && let Some(limit) = criteria.max_required_years
            && let Some(years) = required_years(description)
            && f64::from(years) > limit
        {
            return stopped(Rule::Experience, format!("requires {years}+ years"));
        }
    }
    None
}
