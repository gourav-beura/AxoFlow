//! The rules of match scoring (docs/adr/0058-match-scores.md): what of a profile and its answers may be sent, the two
//! blocks of a request, the most a request can cost, the checks on an answer, and when a job is scored or out of date.
//! Both lists of what is sent are allow lists, so a question or field added later is not sent until someone adds it.

use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::Serialize;

use crate::answers::{Key, Reply};
use crate::model_call::{Tokens, batch_cost_nanodollars};
use crate::profile::{Certification, Details, Education, Experience, Project};
use crate::screen::Salary;

/// The most the server commits to scoring in one day, in billionths of a dollar: 1 US dollar.
pub const DAILY_LIMIT_NANO: u64 = 1_000_000_000;
/// The most requests in one batch.
pub const BATCH_MAX: usize = 40;
/// The `max_tokens` of each request. Thinking counts as output.
pub const MAX_OUTPUT_TOKENS: u64 = 3_000;
/// The most bytes of a posting's description, and of the profile part of the candidate block.
pub const PART_LIMIT: usize = 24_000;
/// Added to the bytes of a request for what the API adds, such as the structured output's own instruction.
pub const OVERHEAD_TOKENS: u64 = 2_000;
/// How often a request that did not run is tried for the same inputs.
pub const MAX_TRIES: u32 = 3;
/// The most characters of a posting's title, company or location that are sent.
const MAX_HEADING: usize = 500;

/// The answers that are sent.
pub const SENT_ANSWERS: [&str; 9] = [
    "target_titles",
    "target_locations",
    "work_arrangement",
    "employment_type",
    "relocate",
    "pay_expectation",
    "work_authorized",
    "sponsorship_now",
    "sponsorship_future",
];

/// The answers that are never sent. Every question is in one of the two lists, which a test checks.
pub const NOT_SENT_ANSWERS: [&str; 10] = [
    "gender",
    "hispanic_or_latino",
    "race",
    "veteran_status",
    "disability",
    "work_permit",
    "start_availability",
    "excluded_title_words",
    "excluded_locations",
    "excluded_companies",
];

/// The most a request of this many bytes can cost in a batch: a token covers at least one byte, so every byte counts as
/// a token at the cache-write price, and the whole output is used.
pub fn ceiling_nanodollars(model: &str, bytes: usize) -> Option<u64> {
    let tokens = Tokens {
        input: 0,
        cache_read: 0,
        cache_write: u64::try_from(bytes).ok()?.checked_add(OVERHEAD_TOKENS)?,
        output: MAX_OUTPUT_TOKENS,
    };
    batch_cost_nanodollars(model, tokens)
}

/// What is sent about the candidate.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Candidate {
    pub profile: SentProfile,
    pub answers: Vec<SentAnswer>,
    /// Whether entries were left out of the profile to keep it within its limit.
    #[serde(skip_serializing_if = "core::ops::Not::not")]
    pub profile_was_cut: bool,
}

/// The fields of a profile that are sent. There is no name, contact detail, link, place or education date.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SentProfile {
    pub summary: Option<String>,
    pub experience: Vec<SentExperience>,
    pub education: Vec<SentEducation>,
    pub projects: Vec<SentProject>,
    pub skills: Vec<String>,
    pub certifications: Vec<SentCertification>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SentExperience {
    pub company: Option<String>,
    pub title: Option<String>,
    pub start: Option<String>,
    pub end: Option<String>,
    pub highlights: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SentEducation {
    pub school: Option<String>,
    pub degree: Option<String>,
    pub field: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SentProject {
    pub name: Option<String>,
    pub highlights: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct SentCertification {
    pub name: Option<String>,
    pub issuer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SentAnswer {
    pub question: String,
    pub country: Option<String>,
    pub answer: Vec<String>,
}

impl Candidate {
    /// Passes every text of the profile through `change`. A text it returns nothing for is left out.
    pub fn change_profile_texts(&mut self, change: &dyn Fn(&str) -> Option<String>) {
        let one = |text: &mut Option<String>| *text = text.take().and_then(|text| change(&text));
        let profile = &mut self.profile;
        one(&mut profile.summary);
        for e in &mut profile.experience {
            [&mut e.company, &mut e.title, &mut e.start, &mut e.end]
                .into_iter()
                .for_each(one);
            change_all(&mut e.highlights, change);
        }
        for e in &mut profile.education {
            [&mut e.school, &mut e.degree, &mut e.field]
                .into_iter()
                .for_each(one);
        }
        for p in &mut profile.projects {
            one(&mut p.name);
            change_all(&mut p.highlights, change);
        }
        change_all(&mut profile.skills, change);
        for c in &mut profile.certifications {
            [&mut c.name, &mut c.issuer].into_iter().for_each(one);
        }
    }

    /// As `change_profile_texts`, for the texts of the answers.
    pub fn change_answer_texts(&mut self, change: &dyn Fn(&str) -> Option<String>) {
        for answer in &mut self.answers {
            change_all(&mut answer.answer, change);
        }
    }

    /// Cuts the profile to its limit, by whole entries, and says so. It is done last, on the texts that are sent.
    pub fn cut_to_limit(&mut self) {
        let (profile, cut) = cut(core::mem::take(&mut self.profile));
        self.profile = profile;
        self.profile_was_cut = cut;
    }

    /// Every text of the profile, one by one. A phrase the answer credits must stand in one of them.
    pub fn profile_texts(&self) -> Vec<&str> {
        let profile = &self.profile;
        let mut texts: Vec<&str> = Vec::new();
        texts.extend(profile.summary.as_deref());
        for e in &profile.experience {
            texts.extend(
                [&e.company, &e.title, &e.start, &e.end]
                    .into_iter()
                    .flatten()
                    .map(String::as_str),
            );
            texts.extend(e.highlights.iter().map(String::as_str));
        }
        for e in &profile.education {
            texts.extend(
                [&e.school, &e.degree, &e.field]
                    .into_iter()
                    .flatten()
                    .map(String::as_str),
            );
        }
        for p in &profile.projects {
            texts.extend(p.name.as_deref());
            texts.extend(p.highlights.iter().map(String::as_str));
        }
        texts.extend(profile.skills.iter().map(String::as_str));
        for c in &profile.certifications {
            texts.extend(
                [&c.name, &c.issuer]
                    .into_iter()
                    .flatten()
                    .map(String::as_str),
            );
        }
        texts
    }
}

fn change_all(texts: &mut Vec<String>, change: &dyn Fn(&str) -> Option<String>) {
    *texts = texts.iter().filter_map(|text| change(text)).collect();
}

/// What may be sent from a saved profile and the account's replies, within the profile's limit.
pub fn candidate<'a>(
    details: &Details,
    answers: impl IntoIterator<Item = (&'a Key, &'a Reply)>,
) -> Candidate {
    let mut candidate = allowed(details, answers);
    candidate.cut_to_limit();
    candidate
}

/// Everything of a saved profile and the account's replies that may be sent, before any text is replaced or cut.
/// Declined questions are not sent. An answer is checked against this, and its mark says when the inputs changed.
pub fn allowed<'a>(
    details: &Details,
    answers: impl IntoIterator<Item = (&'a Key, &'a Reply)>,
) -> Candidate {
    let answers = answers
        .into_iter()
        .filter(|(key, _)| SENT_ANSWERS.contains(&key.question.id))
        .filter_map(|(key, reply)| match reply {
            Reply::Answered { values } => Some(SentAnswer {
                question: key.question.id.to_string(),
                country: key.country.map(str::to_string),
                answer: values.clone(),
            }),
            Reply::Declined {} => None,
        })
        .collect();
    Candidate {
        profile: allowed_profile(details),
        answers,
        profile_was_cut: false,
    }
}

fn fits_limit(profile: &SentProfile) -> bool {
    serde_json::to_string(profile).is_ok_and(|text| text.len() <= PART_LIMIT)
}

/// Adds one entry, and takes it out again when the profile no longer fits.
fn add<T>(
    profile: &mut SentProfile,
    cut: &mut bool,
    list: fn(&mut SentProfile) -> &mut Vec<T>,
    entry: T,
) -> bool {
    list(profile).push(entry);
    if fits_limit(profile) {
        return true;
    }
    list(profile).pop();
    *cut = true;
    false
}

/// The allowed fields. Each struct is taken apart with every field named, so a field added to the profile does not
/// compile here until someone decides whether it is sent.
fn allowed_profile(details: &Details) -> SentProfile {
    let Details {
        name: _,
        email: _,
        phone: _,
        address: _,
        linkedin: _,
        github: _,
        website: _,
        summary,
        education,
        experience,
        projects,
        skills,
        certifications,
    } = details;
    let experience = experience
        .iter()
        .map(
            |Experience {
                 company,
                 title,
                 location: _,
                 start,
                 end,
                 highlights,
             }| SentExperience {
                company: company.clone(),
                title: title.clone(),
                start: start.clone(),
                end: end.clone(),
                highlights: highlights.clone(),
            },
        )
        .collect();
    let education = education
        .iter()
        .map(
            |Education {
                 school,
                 degree,
                 field,
                 start: _,
                 end: _,
             }| SentEducation {
                school: school.clone(),
                degree: degree.clone(),
                field: field.clone(),
            },
        )
        .collect();
    let projects = projects
        .iter()
        .map(
            |Project {
                 name,
                 link: _,
                 highlights,
             }| SentProject {
                name: name.clone(),
                highlights: highlights.clone(),
            },
        )
        .collect();
    let certifications = certifications
        .iter()
        .map(
            |Certification {
                 name,
                 issuer,
                 date: _,
             }| SentCertification {
                name: name.clone(),
                issuer: issuer.clone(),
            },
        )
        .collect();
    SentProfile {
        summary: summary.clone(),
        experience,
        education,
        projects,
        skills: skills.clone(),
        certifications,
    }
}

/// The profile entry by entry until the limit, and whether anything was left out.
fn cut(whole: SentProfile) -> (SentProfile, bool) {
    let SentProfile {
        summary,
        experience,
        education,
        projects,
        skills,
        certifications,
    } = whole;
    let mut profile = SentProfile {
        summary,
        ..SentProfile::default()
    };
    let mut cut = false;
    if !fits_limit(&profile) {
        profile.summary = None;
        cut = true;
    }
    for mut entry in experience {
        let highlights = core::mem::take(&mut entry.highlights);
        if !add(&mut profile, &mut cut, |p| &mut p.experience, entry) {
            continue;
        }
        for highlight in highlights {
            if let Some(last) = profile.experience.last_mut() {
                last.highlights.push(highlight);
            }
            if !fits_limit(&profile) {
                if let Some(last) = profile.experience.last_mut() {
                    last.highlights.pop();
                }
                cut = true;
            }
        }
    }
    for entry in education {
        add(&mut profile, &mut cut, |p| &mut p.education, entry);
    }
    for entry in projects {
        add(&mut profile, &mut cut, |p| &mut p.projects, entry);
    }
    for skill in skills {
        add(&mut profile, &mut cut, |p| &mut p.skills, skill);
    }
    for entry in certifications {
        add(&mut profile, &mut cut, |p| &mut p.certifications, entry);
    }
    (profile, cut)
}

/// What of a posting is sent. There is no link.
#[derive(Debug, Clone, Copy, Default)]
pub struct PostingFacts<'a> {
    pub title: Option<&'a str>,
    pub company: Option<&'a str>,
    pub location: Option<&'a str>,
    pub salary: Option<&'a Salary>,
    pub description: &'a str,
}

#[derive(Serialize)]
struct SentPosting<'a> {
    title: Option<&'a str>,
    company: Option<&'a str>,
    location: Option<&'a str>,
    salary: Option<SentSalary<'a>>,
    description: &'a str,
    #[serde(skip_serializing_if = "core::ops::Not::not")]
    description_was_cut: bool,
}

#[derive(Serialize)]
struct SentSalary<'a> {
    min: Option<f64>,
    max: Option<f64>,
    currency: Option<&'a str>,
}

/// The start of a text, at most this many bytes, in whole characters.
fn cut_bytes(text: &str, max: usize) -> &str {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.get(..end).unwrap_or_default()
}

fn heading(text: Option<&str>) -> Option<&str> {
    text.map(|text| {
        text.char_indices()
            .nth(MAX_HEADING)
            .and_then(|(end, _)| text.get(..end))
            .unwrap_or(text)
    })
}

/// The posting as one JSON object, so that nothing in it can stand outside its own value.
pub fn posting_block(facts: PostingFacts<'_>) -> String {
    let description = cut_bytes(facts.description, PART_LIMIT);
    let sent = SentPosting {
        title: heading(facts.title),
        company: heading(facts.company),
        location: heading(facts.location),
        salary: facts.salary.map(|salary| SentSalary {
            min: salary.min,
            max: salary.max,
            currency: heading(salary.currency.as_deref()),
        }),
        description,
        description_was_cut: description.len() < facts.description.len(),
    };
    // Texts and numbers only, which always serialize.
    serde_json::to_string(&sent).unwrap_or_default()
}

/// What the model may name as the thing that speaks against the job.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Concern {
    None,
    Role,
    Seniority,
    Location,
    WorkAuthorization,
    Pay,
}

impl Concern {
    const ALL: [Concern; 6] = [
        Concern::None,
        Concern::Role,
        Concern::Seniority,
        Concern::Location,
        Concern::WorkAuthorization,
        Concern::Pay,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Concern::None => "none",
            Concern::Role => "role",
            Concern::Seniority => "seniority",
            Concern::Location => "location",
            Concern::WorkAuthorization => "work_authorization",
            Concern::Pay => "pay",
        }
    }

    pub fn from_name(name: &str) -> Option<Concern> {
        Concern::ALL.into_iter().find(|c| c.as_str() == name)
    }
}

/// An answer as the model gave it.
#[derive(Debug, Clone, PartialEq)]
pub struct Reported {
    pub score: f64,
    pub fits: Vec<String>,
    pub gaps: Vec<String>,
    pub concern: String,
}

/// An answer that may be shown. The score is in tenths, from 10 to 50.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Checked {
    pub score_tenths: i16,
    pub fits: Vec<String>,
    pub gaps: Vec<String>,
    pub concern: Concern,
}

/// Checks an answer against what is stored when it is read: `candidate` is the saved profile as `allowed` gives it,
/// with no text replaced or cut, so that the mark of a removed value is never a phrase of it. None when it cannot be used: a score out of range, an
/// unknown concern, or a score of 3.0 or more with no phrase from the profile while the inputs are those that were sent.
pub fn check_answer(
    reported: Reported,
    candidate: Option<&Candidate>,
    posting: &[&str],
    inputs_changed: bool,
) -> Option<Checked> {
    if !(1.0..=5.0).contains(&reported.score) {
        return None;
    }
    // `f64::round` is not in `core`. The value is positive, so this rounds to the nearest tenth.
    let score_tenths = (reported.score * 10.0 + 0.5) as i16;
    let concern = Concern::from_name(&reported.concern)?;
    let profile: Vec<String> = candidate
        .map(|c| c.profile_texts().into_iter().map(plain).collect())
        .unwrap_or_default();
    let posting: Vec<String> = posting.iter().copied().map(plain).collect();
    let fits = kept(reported.fits, 3, |phrase| {
        profile.iter().any(|text| stands(phrase, text))
    });
    let gaps = kept(reported.gaps, 2, |phrase| {
        posting.iter().any(|text| stands(phrase, text))
            && !profile.iter().any(|text| stands(phrase, text))
    });
    if score_tenths >= 30 && fits.is_empty() && !inputs_changed {
        return None;
    }
    Some(Checked {
        score_tenths,
        fits,
        gaps,
        concern,
    })
}

/// In lower case, with each run of white space as one space.
fn plain(text: &str) -> String {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();
    words.join(" ")
}

/// Whether the phrase stands in the text on whole words. Both are `plain`.
fn stands(phrase: &str, text: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let (starts, ends) = (word(phrase.chars().next()), word(phrase.chars().last()));
    let mut from = 0;
    while let Some(found) = text.get(from..).and_then(|rest| rest.find(phrase)) {
        let at = from + found;
        let before = text.get(..at).and_then(|head| head.chars().last());
        let after = text
            .get(at + phrase.len()..)
            .and_then(|tail| tail.chars().next());
        if !(starts && word(before)) && !(ends && word(after)) {
            return true;
        }
        from = at
            + text
                .get(at..)
                .and_then(|rest| rest.chars().next())
                .map_or(1, char::len_utf8);
    }
    false
}

/// A link or an address, which no phrase may hold.
fn holds_link(phrase: &str) -> bool {
    let lower = phrase.to_lowercase();
    lower.contains('@')
        || lower.contains('\u{ff20}')
        || lower.contains("://")
        || lower.contains("www.")
        || holds_host(&lower)
}

/// Whether a host name stands in a text in lower case: one that ends in `.com` or `.org`, whatever follows it, or any
/// with a dot and a path, a query or a port. `.js` is no ending, so that `Node.js/React` stays a phrase.
fn holds_host(lower: &str) -> bool {
    let part = |c: char| c.is_alphanumeric() || matches!(c, '.' | '-');
    let mut rest = lower;
    while let Some(start) = rest.find(part) {
        let tail = rest.get(start..).unwrap_or_default();
        let length = tail.find(|c| !part(c)).unwrap_or(tail.len());
        let (run, after) = tail.split_at_checked(length).unwrap_or((tail, ""));
        rest = after;
        let Some((host, ending)) = run.trim_matches(['.', '-']).rsplit_once('.') else {
            continue;
        };
        if host.is_empty() || ending.chars().count() < 2 || !ending.chars().all(char::is_alphabetic)
        {
            continue;
        }
        let mut next = after.chars();
        let followed = match next.next() {
            Some('/' | '?' | '#') => true,
            Some(':') => next.next().is_some_and(|c| c.is_ascii_digit()),
            _ => false,
        };
        if matches!(ending, "com" | "org") || (followed && ending != "js") {
            return true;
        }
    }
    false
}

/// The first `max` phrases of 2 to 60 characters, with a letter or digit and no link, that pass `found`, which gets the phrase `plain`.
fn kept(phrases: Vec<String>, max: usize, found: impl Fn(&str) -> bool) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    for phrase in phrases {
        let words: Vec<&str> = phrase.split_whitespace().collect();
        let phrase = words.join(" ");
        let length = phrase.chars().count();
        if (2..=60).contains(&length)
            && phrase.chars().any(char::is_alphanumeric)
            && !holds_link(&phrase)
            && !phrase.chars().any(char::is_control)
            && !kept.contains(&phrase)
            && found(&plain(&phrase))
        {
            kept.push(phrase);
        }
        if kept.len() == max {
            break;
        }
    }
    kept
}

/// How a request ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestOutcome {
    Scored,
    /// The model produced something that cannot be used.
    Failed,
    /// The request did not run.
    NotRun,
}

impl RequestOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            RequestOutcome::Scored => "scored",
            RequestOutcome::Failed => "failed",
            RequestOutcome::NotRun => "not_run",
        }
    }
}

/// The marks of the two blocks of a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Marks<'a> {
    pub candidate: &'a str,
    pub posting: &'a str,
}

/// The latest request of a job.
#[derive(Debug, Clone, Copy)]
pub struct LastRequest<'a> {
    /// None while its batch is open.
    pub outcome: Option<RequestOutcome>,
    /// The person asked for it to be scored again.
    pub refresh: bool,
    pub marks: Marks<'a>,
}

/// What is stored about one job.
#[derive(Debug, Clone, Copy)]
pub struct Facts<'a> {
    /// A pulled job that is listed, found and has a description, of an account with job titles.
    pub eligible: bool,
    /// The mark of the candidate block now. None without a saved profile.
    pub candidate: Option<&'a str>,
    pub posting: &'a str,
    pub last: Option<LastRequest<'a>>,
    /// The requests that did not run with the marks of the latest one.
    pub tries: u32,
    /// The marks of the latest score.
    pub scored: Option<Marks<'a>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScoreState {
    None,
    Waiting,
    Scored,
    Failed,
}

impl ScoreState {
    pub fn as_str(self) -> &'static str {
        match self {
            ScoreState::None => "none",
            ScoreState::Waiting => "waiting",
            ScoreState::Scored => "scored",
            ScoreState::Failed => "failed",
        }
    }
}

/// Which part of the order a job is sent in: jobs with no score come first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Turn {
    New,
    Update,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Standing {
    pub state: ScoreState,
    /// The score was made from inputs that have changed since.
    pub stale: bool,
    /// Set when the job is to be sent.
    pub send: Option<Turn>,
    /// A request for it is in an open batch.
    pub sending: bool,
    /// The update button would queue it.
    pub queueable: bool,
}

/// Where a job's score stands. Nothing that has a result is sent again unless the person asked.
pub fn standing(facts: Facts<'_>) -> Standing {
    let now = |marks: Marks<'_>| {
        Some(marks.candidate) == facts.candidate && marks.posting == facts.posting
    };
    let stale = facts.candidate.is_some() && facts.scored.is_some_and(|marks| !now(marks));
    let unscored = facts.scored.is_none();
    let sending = facts.last.is_some_and(|last| last.outcome.is_none());
    let spent_tries = facts.last.is_some_and(|last| {
        last.outcome == Some(RequestOutcome::NotRun) && now(last.marks) && facts.tries >= MAX_TRIES
    });
    let failed = spent_tries
        || facts
            .last
            .is_some_and(|last| last.outcome == Some(RequestOutcome::Failed));
    let turn = match facts.last {
        None => Some(Turn::New),
        Some(last) if last.outcome.is_none() => None,
        Some(last) if last.refresh => Some(Turn::Update),
        Some(last) if last.outcome == Some(RequestOutcome::NotRun) && !spent_tries => {
            Some(if unscored { Turn::New } else { Turn::Update })
        }
        Some(_) => None,
    };
    let can_send = facts.eligible && facts.candidate.is_some();
    let send = turn.filter(|_| can_send);
    let asked = facts.last.is_some_and(|last| last.refresh);
    let queueable = can_send && !sending && !asked && (stale || (failed && unscored));
    let state = if !unscored {
        ScoreState::Scored
    } else if failed && !asked {
        ScoreState::Failed
    } else if facts.eligible {
        ScoreState::Waiting
    } else {
        ScoreState::None
    };
    Standing {
        state,
        stale,
        send,
        sending,
        queueable,
    }
}

/// How many of these requests, in order, fit what the day has left, and no more than one batch holds. It stops at the
/// first that does not fit.
pub fn fitting(ceilings: &[u64], committed_nano: u64) -> usize {
    let mut left = DAILY_LIMIT_NANO.saturating_sub(committed_nano);
    ceilings
        .iter()
        .take(BATCH_MAX)
        .take_while(|&&ceiling| match left.checked_sub(ceiling) {
            Some(rest) => {
                left = rest;
                true
            }
            None => false,
        })
        .count()
}
