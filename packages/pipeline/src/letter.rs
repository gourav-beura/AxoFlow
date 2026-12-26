//! The rules of a cover letter (docs/adr/0061-writer-and-reviewer.md): what a letter is, the checks code makes before
//! the Reviewer, what the Reviewer's answer comes to, the daily limit and the highest cost of a call, and where a job
//! stands with writing. Nothing here calls a model or reads a clock.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::model_call::{Tokens, cost_nanodollars};
use crate::scoring::{OVERHEAD_TOKENS, SentProfile, plain, stands};
use crate::stage::Stage;

/// The most the server commits to writing and reviewing in one day, in billionths of a dollar: 3 US dollars.
pub const DAILY_WRITING_LIMIT_NANO: u64 = 3_000_000_000;
/// The `max_tokens` of each call. Thinking counts as output.
pub const WRITING_MAX_TOKENS: u64 = 12_000;
/// The most words of a letter.
pub const MAX_WORDS: usize = 350;
/// The most findings kept of one check.
pub const MAX_FINDINGS: usize = 10;
/// The most characters of one finding.
pub const MAX_FINDING_CHARS: usize = 300;
/// The most characters of the comment you give when you ask again.
pub const MAX_COMMENT_CHARS: usize = 1_000;
/// How long writing waits after Claude did not answer or refused.
pub const WRITING_PAUSE_MS: i64 = 10 * 60 * 1000;
/// What the job says when the model refused.
pub const DECLINED_REASON: &str = "Claude declined to write or check this letter.";
/// What the job says when the answer could not be used twice in a row.
pub const UNUSABLE_REASON: &str = "Claude's answer could not be used twice in a row.";

/// One sentence of a letter, with the phrases of the profile that the Writer says support it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sentence {
    pub text: String,
    pub evidence: Vec<String>,
    /// True when a new paragraph starts with this sentence.
    pub starts_paragraph: bool,
}

/// The greeting code writes, which the checks never see.
pub fn greeting(company: Option<&str>) -> String {
    match company.map(str::trim).filter(|company| !company.is_empty()) {
        Some(company) => format!("Dear {company} team,"),
        None => "Dear hiring team,".to_string(),
    }
}

/// The first MAX_FINDINGS findings, each cut to MAX_FINDING_CHARS characters.
pub fn cut_findings(findings: impl IntoIterator<Item = String>) -> Vec<String> {
    findings
        .into_iter()
        .take(MAX_FINDINGS)
        .map(|finding| finding.chars().take(MAX_FINDING_CHARS).collect())
        .collect()
}

/// The checks code makes on a letter before the Reviewer sees it. `profile` is every text of the profile that was
/// sent, `posting` is the posting block and `company` the posting's company. Empty when the letter passes.
pub fn code_findings(
    sentences: &[Sentence],
    profile: &[&str],
    posting: &str,
    company: Option<&str>,
) -> Vec<String> {
    let profile: Vec<String> = profile.iter().map(|text| plain(text)).collect();
    let company = plain(company.unwrap_or_default());
    // A name such as `Booking.com` or `Socket.IO` is no link when the profile or the company's name holds it.
    let named = |host: &str| {
        TECH_NAMES.contains(&host)
            || stands(host, &company)
            || profile.iter().any(|text| stands(host, text))
    };
    let posting_numbers = numbers(posting);
    let mut findings = Vec::new();
    let words: usize = sentences
        .iter()
        .map(|sentence| sentence.text.split_whitespace().count())
        .sum();
    if words == 0 {
        findings.push("The letter has no sentences.".to_string());
    }
    if words > MAX_WORDS {
        findings.push(format!(
            "The letter has {words} words, and may have at most {MAX_WORDS}."
        ));
    }
    for (index, sentence) in sentences.iter().enumerate() {
        let number = index + 1;
        for phrase in &sentence.evidence {
            let sought = plain(phrase);
            if sought.is_empty() || !profile.iter().any(|text| stands(&sought, text)) {
                findings.push(format!(
                    "Sentence {number}: \"{phrase}\" is not word for word in your profile."
                ));
            }
        }
        let evidence: Vec<String> = sentence
            .evidence
            .iter()
            .flat_map(|phrase| numbers(phrase))
            .collect();
        for found in numbers(&sentence.text) {
            if !evidence.contains(&found) && !posting_numbers.contains(&found) {
                findings.push(format!(
                    "Sentence {number}: the number {found} is in neither its evidence nor the posting."
                ));
            }
        }
        if holds_hidden(&sentence.text) {
            findings.push(format!(
                "Sentence {number}: it holds a character you cannot see."
            ));
        }
        if holds_link(&sentence.text, named) || holds_phone(&sentence.text) {
            findings.push(format!(
                "Sentence {number}: it holds a link, email address or phone number."
            ));
        }
        if holds_placeholder(&sentence.text) {
            findings.push(format!(
                "Sentence {number}: it holds a placeholder, such as [Company]."
            ));
        }
    }
    cut_findings(findings)
}

/// The numbers of a text, each without its grouping commas and a trailing `.0`.
fn numbers(text: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut run = String::new();
    for character in text.chars().chain([' ']) {
        if character.is_numeric() || (matches!(character, ',' | '.') && !run.is_empty()) {
            run.push(character);
            continue;
        }
        let number: String = run
            .trim_end_matches([',', '.'])
            .chars()
            .filter(|c| *c != ',')
            .collect();
        let number = number.strip_suffix(".0").unwrap_or(&number);
        if !number.is_empty() {
            found.push(number.to_string());
        }
        run.clear();
    }
    found
}

/// A character that does not show, or that changes the order text shows in: a control, zero-width or bidirectional
/// character. The text you read would not be the text you copy.
fn holds_hidden(text: &str) -> bool {
    text.chars().any(|c| {
        c.is_control()
            || matches!(
                c,
                '\u{00ad}'
                    | '\u{034f}'
                    | '\u{061c}'
                    | '\u{115f}'
                    | '\u{1160}'
                    | '\u{17b4}'
                    | '\u{17b5}'
                    | '\u{180e}'
                    | '\u{200b}'..='\u{200f}'
                    | '\u{2028}'..='\u{202e}'
                    | '\u{2060}'..='\u{206f}'
                    | '\u{3164}'
                    | '\u{feff}'
                    | '\u{ffa0}'
                    | '\u{e0000}'..='\u{e007f}'
            )
    })
}

/// The endings that make a word with a dot a link, when nothing else follows it.
const HOST_ENDINGS: [&str; 24] = [
    "ai", "app", "biz", "ca", "careers", "co", "com", "de", "dev", "eu", "in", "info", "io",
    "jobs", "ly", "me", "net", "online", "org", "sh", "site", "tech", "uk", "xyz",
];

/// Names of tools that look like a host.
const TECH_NAMES: [&str; 4] = ["ado.net", "asp.net", "socket.io", "vb.net"];

/// An address: one with `@`, a scheme or `www.`, a host with a path, query or port, or a bare host with a known ending
/// that `named` does not know. `.js` is no ending, so that `Node.js/React` stays a phrase.
fn holds_link(text: &str, named: impl Fn(&str) -> bool) -> bool {
    let lower = text.to_lowercase();
    if ["@", "\u{ff20}", "://", "www."]
        .iter()
        .any(|mark| lower.contains(mark))
    {
        return true;
    }
    let part = |c: char| c.is_alphanumeric() || matches!(c, '.' | '-');
    let mut rest = lower.as_str();
    while let Some(start) = rest.find(part) {
        let tail = rest.get(start..).unwrap_or_default();
        let length = tail.find(|c| !part(c)).unwrap_or(tail.len());
        let (run, after) = tail.split_at_checked(length).unwrap_or((tail, ""));
        rest = after;
        let run = run.trim_matches(['.', '-']);
        let Some((host, ending)) = run.rsplit_once('.') else {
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
        if (followed && ending != "js") || (HOST_ENDINGS.contains(&ending) && !named(run)) {
            return true;
        }
    }
    false
}

/// A run of digits and phone marks with 10 digits or more, or a number written as `555-0142`. The marks are those the
/// redaction reads: any space, dash, slash, dot or bracket.
fn holds_phone(text: &str) -> bool {
    let plain: String = text
        .chars()
        .map(|c| match c {
            '\u{2010}'..='\u{2015}' | '\u{2212}' => '-',
            c if c.is_whitespace() => ' ',
            c => c,
        })
        .collect();
    let in_phone = |c: char| c.is_numeric() || matches!(c, ' ' | '-' | '.' | '(' | ')' | '+' | '/');
    plain.split(|c| !in_phone(c)).any(|run| {
        let digits = run.chars().filter(|c| c.is_numeric()).count();
        let local = run.split_whitespace().any(|word| {
            word.trim_matches('.')
                .split_once('-')
                .is_some_and(|(head, tail)| {
                    head.len() == 3
                        && tail.len() == 4
                        && head.chars().chain(tail.chars()).all(char::is_numeric)
                })
        });
        digits >= 10 || local
    })
}

/// Words in square, curly or angle brackets, which a letter written for one company does not hold.
fn holds_placeholder(text: &str) -> bool {
    [('[', ']'), ('{', '}'), ('<', '>')]
        .into_iter()
        .any(|(open, close)| {
            text.split(open).skip(1).any(|rest| {
                rest.split_once(close)
                    .is_some_and(|(inside, _)| inside.chars().any(char::is_alphabetic))
            })
        })
}

/// What the Reviewer said about one sentence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Judged {
    /// The sentence's number, from 1.
    pub number: i64,
    /// Whether the profile supports it.
    pub supported: bool,
    /// Whether it says something about the candidate.
    pub about_you: bool,
    pub problem: Option<String>,
}

/// The findings of the Reviewer's answer. None when it cannot be used: a sentence is left out or answered twice, or a
/// number does not exist. An empty list is a pass.
pub fn review_findings(sentences: &[Sentence], judged: &[Judged]) -> Option<Vec<String>> {
    if judged.len() != sentences.len() {
        return None;
    }
    let mut findings = Vec::new();
    for (index, sentence) in sentences.iter().enumerate() {
        let number = i64::try_from(index + 1).ok()?;
        let mut mine = judged.iter().filter(|judged| judged.number == number);
        let (Some(one), None) = (mine.next(), mine.next()) else {
            return None;
        };
        let problem = one
            .problem
            .as_deref()
            .map(str::trim)
            .filter(|problem| !problem.is_empty());
        let finding = if let Some(problem) = problem {
            Some(problem)
        } else if !one.supported {
            Some("your profile does not support it.")
        } else if one.about_you && sentence.evidence.is_empty() {
            Some("it says something about you with nothing from your profile behind it.")
        } else {
            None
        };
        if let Some(finding) = finding {
            findings.push(format!("Sentence {number}: {finding}"));
        }
    }
    Some(cut_findings(findings))
}

/// The most a call with a request of this many bytes can cost: a token covers at least one byte, so every byte counts
/// as a token at the cache-write price, and the whole output is used.
pub fn writing_ceiling(model: &str, bytes: usize) -> Option<u64> {
    let tokens = Tokens {
        input: 0,
        cache_read: 0,
        cache_write: u64::try_from(bytes).ok()?.checked_add(OVERHEAD_TOKENS)?,
        output: WRITING_MAX_TOKENS,
    };
    cost_nanodollars(model, tokens)
}

/// Where the profile holds a phrase, in words for the person, such as `Experience: Engineer, Acme`.
pub fn place_of(phrase: &str, profile: &SentProfile) -> Option<String> {
    let sought = plain(phrase);
    if sought.is_empty() {
        return None;
    }
    let holds = |text: &str| stands(&sought, &plain(text));
    let any = |texts: &[&Option<String>], more: &[String]| {
        texts.iter().any(|text| text.as_deref().is_some_and(holds))
            || more.iter().any(|text| holds(text))
    };
    let named = |section: &str, parts: &[&Option<String>]| {
        let name: Vec<&str> = parts.iter().filter_map(|part| part.as_deref()).collect();
        if name.is_empty() {
            section.to_string()
        } else {
            format!("{section}: {}", name.join(", "))
        }
    };
    if profile.summary.as_deref().is_some_and(holds) {
        return Some("Summary".to_string());
    }
    if let Some(e) = profile
        .experience
        .iter()
        .find(|e| any(&[&e.company, &e.title, &e.start, &e.end], &e.highlights))
    {
        return Some(named("Experience", &[&e.title, &e.company]));
    }
    if let Some(e) = profile
        .education
        .iter()
        .find(|e| any(&[&e.school, &e.degree, &e.field], &[]))
    {
        return Some(named("Education", &[&e.school]));
    }
    if let Some(p) = profile
        .projects
        .iter()
        .find(|p| any(&[&p.name], &p.highlights))
    {
        return Some(named("Project", &[&p.name]));
    }
    if any(&[], &profile.skills) {
        return Some("Skills".to_string());
    }
    profile
        .certifications
        .iter()
        .any(|c| any(&[&c.name, &c.issuer], &[]))
        .then(|| "Certifications".to_string())
}

/// Where a pulled job stands with writing its letter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WritingState {
    /// Queued before letters were written, and not released.
    QueuedBefore,
    Writing,
    /// The letter is written and waits for its checks.
    FactCheck,
    /// The Reviewer's station holds the job.
    Reviewing,
    WaitingApproval,
    Approved,
    NeedsYou,
}

impl WritingState {
    pub fn as_str(self) -> &'static str {
        match self {
            WritingState::QueuedBefore => "queued_before",
            WritingState::Writing => "writing",
            WritingState::FactCheck => "fact_check",
            WritingState::Reviewing => "reviewing",
            WritingState::WaitingApproval => "waiting_approval",
            WritingState::Approved => "approved",
            WritingState::NeedsYou => "needs_you",
        }
    }
}

/// Why a released job is not being written now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocker {
    NoKey,
    NoProfile,
    NoDescription,
    LimitReached,
    Unavailable,
}

impl Blocker {
    pub fn as_str(self) -> &'static str {
        match self {
            Blocker::NoKey => "no_key",
            Blocker::NoProfile => "no_profile",
            Blocker::NoDescription => "no_description",
            Blocker::LimitReached => "limit_reached",
            Blocker::Unavailable => "unavailable",
        }
    }
}

/// What a job and its account and server hold that writing turns on.
#[derive(Debug, Clone, Copy)]
pub struct WritingFacts {
    pub stage: Stage,
    pub held: bool,
    pub released: bool,
    /// A station holds the job now.
    pub claimed: bool,
    pub has_description: bool,
    pub has_profile: bool,
    pub has_key: bool,
    /// Today's limit has no room for the next call.
    pub limit_reached: bool,
    /// Claude did not answer or refused, and writing waits.
    pub paused: bool,
}

/// Where a job stands with writing, and what stops it. None for a job that is not a pulled job under way.
pub fn writing_state(facts: WritingFacts) -> Option<(WritingState, Option<Blocker>)> {
    if !facts.held {
        return None;
    }
    let state = match facts.stage {
        Stage::Shortlisted if facts.released => WritingState::Writing,
        Stage::Shortlisted => WritingState::QueuedBefore,
        Stage::Drafted if facts.claimed => WritingState::Reviewing,
        Stage::Drafted => WritingState::FactCheck,
        Stage::AwaitingApproval => WritingState::WaitingApproval,
        Stage::Ready => WritingState::Approved,
        Stage::NeedsYou => WritingState::NeedsYou,
        _ => return None,
    };
    let waiting = matches!(state, WritingState::Writing | WritingState::FactCheck);
    let blocker = [
        (!facts.has_key, Blocker::NoKey),
        (!facts.has_profile, Blocker::NoProfile),
        (!facts.has_description, Blocker::NoDescription),
        (facts.limit_reached, Blocker::LimitReached),
        (facts.paused, Blocker::Unavailable),
    ]
    .into_iter()
    .find_map(|(holds, blocker)| holds.then_some(blocker))
    .filter(|_| waiting && !facts.claimed);
    Some((state, blocker))
}
