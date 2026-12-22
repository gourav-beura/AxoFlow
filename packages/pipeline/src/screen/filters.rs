use alloc::{
    format,
    string::{String, ToString},
    vec::Vec,
};
use spin::Lazy;

use regex::Regex;

use super::pattern::compile;

use super::experience::required_years;
use super::text::{first_match, fold, html_to_text, js_trim};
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

/// Feeds put these where a location should be. They say nothing, so they count as no location.
static NO_LOCATION: Lazy<Regex> = Lazy::new(|| {
    compile(r"(?i)^(n/?a|none|tbd|tba|unknown|various|multiple( locations)?|anywhere|-+|\.+)$")
});

/// The reason a posting is ruled out, or None. Only stated facts rule a job out:
/// a missing location, date, salary or description never does.
pub fn hard_filter(job: &Job, criteria: &Criteria, profile: &Profile, now: f64) -> Option<String> {
    let company = js_trim(&fold(&job.company)).to_string();
    let excluded_company = criteria
        .exclude_companies
        .iter()
        .flatten()
        .any(|name| js_trim(&fold(name)) == company);
    if excluded_company {
        return Some("excluded company".into());
    }

    let titles = criteria.titles.clone().unwrap_or_default();
    if let Some(word) = first_match(titles.exclude.as_deref(), &job.title) {
        return Some(format!("title has excluded word \"{word}\""));
    }
    let include = titles.include.unwrap_or_default();
    if !include.is_empty() && first_match(Some(include.as_slice()), &job.title).is_none() {
        return Some("title has none of the wanted words".into());
    }

    let locations = criteria.locations.clone().unwrap_or_default();
    let location = js_trim(job.location.as_deref().unwrap_or(""));
    if !location.is_empty() && !NO_LOCATION.is_match(location) {
        let always_allowed = first_match(locations.always_allow.as_deref(), location).is_some();
        if !always_allowed {
            if let Some(blocked) = first_match(locations.block.as_deref(), location) {
                return Some(format!("location blocked: {blocked}"));
            }
            let allow = locations.allow.unwrap_or_default();
            if !allow.is_empty() && first_match(Some(allow.as_slice()), location).is_none() {
                return Some("location not in the allowed list".into());
            }
        }
    }

    if let (Some(max_days), Some(posted)) = (criteria.max_age_days, job.posted_at)
        && max_days != 0.0
        && posted != 0.0
        && now - posted > max_days * 86_400_000.0
    {
        return Some(format!("posted more than {max_days} days ago"));
    }

    if let Some(description) = job.description.as_deref().filter(|text| !text.is_empty()) {
        if profile.needs_sponsorship == Some(true) && refuses_sponsorship(description) {
            return Some("no visa sponsorship".into());
        }
        if let Some(limit) = criteria.max_required_years
            && let Some(years) = required_years(description)
            && f64::from(years) > limit
        {
            return Some(format!("requires {years}+ years"));
        }
    }
    None
}
