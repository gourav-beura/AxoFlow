//! Which postings match one candidate: the rules of the screen, fed by the candidate's saved answers and profile
//! (docs/adr/0051-job-ingest.md). Nothing here scores or ranks, and the profile's skills never drop a job.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::answers::{Key, Reply};
use crate::profile::Details;
use crate::screen::{Criteria, Job, Locations, Profile, Titles, hard_filter, keyword, prescore};

/// A posting this many days old, or older, is left out.
pub const MAX_AGE_DAYS: f64 = 30.0;

const DAY_MS: f64 = 86_400_000.0;

/// What one candidate is looking for.
#[derive(Debug, Clone)]
pub struct Wanted {
    criteria: Criteria,
    profile: Profile,
}

/// What the rules say about one posting for one candidate.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Judgement {
    /// The posting matches, for the reason given.
    Match { reason: String },
    /// The title has none of the wanted titles.
    OtherTitle,
    /// The title matches, and only the location rule stops it.
    LeftOutByLocation,
    /// The title matches, and another rule stops it.
    LeftOutByOther,
}

/// The values saved for one list question.
fn saved_list<'a>(
    answers: impl IntoIterator<Item = (&'a Key, &'a Reply)>,
    question: &str,
) -> Vec<String> {
    answers
        .into_iter()
        .filter(|(key, _)| key.question.id == question)
        .filter_map(|(_, reply)| match reply {
            Reply::Answered { values } => Some(values.clone()),
            Reply::Declined {} => None,
        })
        .flatten()
        .collect()
}

/// The places these saved answers want and exclude, with or without a saved job title.
pub fn wanted_places<'a>(
    answers: impl IntoIterator<Item = (&'a Key, &'a Reply)> + Clone,
) -> Locations {
    Locations {
        always_allow: None,
        block: Some(saved_list(answers.clone(), "excluded_locations")),
        allow: Some(saved_list(answers, "target_locations")),
    }
}

/// What the candidate with these saved answers and profile is looking for, or None when no job title is saved.
pub fn wanted<'a>(
    answers: impl IntoIterator<Item = (&'a Key, &'a Reply)> + Clone,
    details: Option<&Details>,
) -> Option<Wanted> {
    let list = |question: &str| saved_list(answers.clone(), question);
    let titles = list("target_titles");
    if titles.is_empty() {
        return None;
    }

    // A country counts when either sponsorship question has an answer for it. It needs sponsorship when one of them
    // says yes.
    let mut countries: Vec<(Option<&str>, bool)> = Vec::new();
    for (key, reply) in answers.clone() {
        if !matches!(key.question.id, "sponsorship_now" | "sponsorship_future") {
            continue;
        }
        let Reply::Answered { values } = reply else {
            continue;
        };
        let yes = values.iter().any(|value| value == "yes");
        match countries.iter_mut().find(|(code, _)| *code == key.country) {
            Some((_, needs)) => *needs |= yes,
            None => countries.push((key.country, yes)),
        }
    }
    let needs_sponsorship = !countries.is_empty() && countries.iter().all(|(_, needs)| *needs);

    Some(Wanted {
        criteria: Criteria {
            titles: Some(Titles {
                include: Some(titles.clone()),
                exclude: Some(list("excluded_title_words")),
                targets: Some(titles),
                adjacent: None,
            }),
            locations: Some(wanted_places(answers.clone())),
            exclude_companies: Some(list("excluded_companies")),
            ..Criteria::default()
        },
        profile: Profile {
            skills: details.map(|details| details.skills.clone()),
            needs_sponsorship: Some(needs_sponsorship),
            ..Profile::default()
        },
    })
}

impl Wanted {
    /// The places this candidate wants and excludes.
    pub fn places(&self) -> Option<&Locations> {
        self.criteria.locations.as_ref()
    }

    /// Judges one posting. `now` is epoch milliseconds. A posting with no date is never too old.
    pub fn judge(&self, job: &Job, now: f64) -> Judgement {
        let titles = self.criteria.titles.clone().unwrap_or_default();
        let wanted = titles.include.unwrap_or_default();
        if !wanted.iter().any(|title| keyword(title)(&job.title)) {
            return Judgement::OtherTitle;
        }
        let anywhere = Criteria {
            locations: None,
            ..self.criteria.clone()
        };
        let too_old = job
            .posted_at
            .is_some_and(|posted| now - posted >= MAX_AGE_DAYS * DAY_MS);
        if too_old || hard_filter(job, &anywhere, &self.profile, now).is_some() {
            return Judgement::LeftOutByOther;
        }
        if hard_filter(job, &self.criteria, &self.profile, now).is_some() {
            return Judgement::LeftOutByLocation;
        }
        let signals = prescore(job, &self.criteria, &self.profile).signals;
        let mut reason = signals.title.note.to_string();
        if signals.skills.known {
            reason = format!("{reason}; {}", signals.skills.note);
        }
        Judgement::Match { reason }
    }
}
