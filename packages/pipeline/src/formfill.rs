//! The rules of filling a whole form (docs/adr/0064-fill-the-whole-form.md): where each field's answer comes from, what
//! code places by itself, how a saved answer picks an option, and what a model's answer must pass before it is typed.
//! Code holds every value and decides every choice. A model only says what a field asks and writes text or picks an
//! option with evidence. Nothing here calls a model or reads a clock.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use crate::answers::{Key, Kind as AnswerKind, QUESTIONS, Question, Reply, Scope};
use crate::fill::{Compare, FormField, Kind, plan};
use crate::letter::{Sentence, code_findings};
use crate::profile::Details;
use crate::scoring::{plain, stands};
use crate::screen::{
    is_country_code, known_place_country, state_code_country, state_name_code, state_name_country,
};

/// The most fields of a form that is filled. A longer one needs you.
pub const MAX_FIELDS: usize = 200;
/// The most options of one menu.
pub const MAX_OPTIONS: usize = 300;
/// The most characters of a written answer, unless the box takes fewer.
pub const MAX_ANSWER_CHARS: usize = 600;
/// The most rounds of writing and checking.
pub const MAX_ROUNDS: u32 = 2;
/// The most readings of a form in one round.
pub const MAX_READINGS: u32 = 3;

/// The questions a form may ask that no model is told to answer: the rest of `QUESTIONS` are search settings.
const ASKABLE: [&str; 14] = [
    "work_authorized",
    "work_permit",
    "sponsorship_now",
    "sponsorship_future",
    "pay_expectation",
    "work_arrangement",
    "employment_type",
    "relocate",
    "start_availability",
    "gender",
    "hispanic_or_latino",
    "race",
    "veteran_status",
    "disability",
];

/// Sponsorship asked for now or in the future: both saved answers together.
pub const EITHER_SPONSORSHIP: &str = "sponsorship_either";

/// What kind of control holds the field.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    Input,
    Textarea,
    Select,
    Radio,
    Checkbox,
    /// A menu that opens. One with no options searches as you type.
    Combobox,
    File,
}

/// One field of the form, as the worker read it. Its texts are the employer's and are data only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub key: String,
    pub id: Option<String>,
    pub label: String,
    pub kind: Kind,
    pub control: Control,
    pub options: Vec<String>,
    pub required: bool,
    pub max_length: Option<usize>,
    pub multiple: bool,
    /// False when a file box takes no PDF.
    pub accepts_pdf: bool,
}

/// Where an answer comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Profile,
    SavedAnswer,
    Write,
    Resume,
    /// A rule of AxoFlow's own: the company's site, or "no" to marketing.
    Rule,
    You,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Profile => "profile",
            Source::SavedAnswer => "saved_answer",
            Source::Write => "write",
            Source::Resume => "resume",
            Source::Rule => "rule",
            Source::You => "you",
        }
    }
}

/// What goes into a field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Text {
        text: String,
        compare: Compare,
    },
    /// The texts of the options to choose.
    Choose(Vec<String>),
    /// A search box: type `query`, and choose the one result whose comma-separated parts hold one of each group. When
    /// no result passes, or none comes in time, `retry` is typed instead, once.
    Search {
        query: String,
        retry: Option<String>,
        matches: Vec<Vec<String>>,
    },
    /// A search box: type `query`, and choose the one result whose whole text is `name`, letter case and spaces aside.
    Exact {
        query: String,
        name: String,
    },
    Resume,
}

impl Value {
    /// The answer as words, for the person. A file has no words here.
    pub fn words(&self) -> String {
        match self {
            Value::Text { text, .. } => text.clone(),
            Value::Choose(options) => options.join(", "),
            Value::Search { matches, .. } => matches
                .iter()
                .filter_map(|group| group.first())
                .cloned()
                .collect::<Vec<_>>()
                .join(", "),
            Value::Exact { name, .. } => name.clone(),
            Value::Resume => String::new(),
        }
    }
}

/// Why a field has no answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    OnlyYou,
    NoAnswer,
    /// The form was not read or written, because there is no key, the limit is reached or the model call failed.
    NotChecked,
    NoOption,
    NoResume,
    FileType,
    NoLetter,
    LetterTooLong,
    TooManyOptions,
    /// A follow-up box whose condition does not hold: an earlier answer shows it does not apply.
    NotNeeded,
}

impl Why {
    pub fn words(self) -> &'static str {
        match self {
            Why::OnlyYou => "Only you can answer this.",
            Why::NoAnswer => "Your profile and saved answers do not answer this.",
            Why::NotChecked => "AxoFlow did not check this, so it is left for you.",
            Why::NoOption => "No option clearly means your answer.",
            Why::NoResume => "No résumé file is stored.",
            Why::FileType => "The form does not take a PDF here.",
            Why::NoLetter => "No checked cover letter is ready.",
            Why::LetterTooLong => "The cover letter is longer than the box takes.",
            Why::TooManyOptions => "The menu has too many options to read.",
            Why::NotNeeded => "Not needed: your earlier answer means this box does not apply.",
        }
    }
}

/// What code does with a field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Code places it.
    Place {
        source: Source,
        value: Value,
    },
    /// The Writer answers it from the profile.
    Write {
        source: Source,
    },
    /// The cover letter box: it takes a letter that passed the checks.
    Letter,
    Leave {
        source: Source,
        why: Why,
    },
    /// No rule covers it, so the Reviewer says what it asks.
    Ask,
}

/// What decisions are made from. It is taken once when a fill starts.
#[derive(Debug, Clone, Copy)]
pub struct Context<'a> {
    pub details: &'a Details,
    pub answers: &'a [(Key, Reply)],
    pub company: Option<&'a str>,
    /// The job's location, as the feed states it.
    pub location: Option<&'a str>,
    pub has_resume: bool,
}

fn lower_label(label: &str) -> String {
    let trimmed = label.trim().trim_end_matches('*');
    plain(trimmed)
}

fn has_word(text: &str, word: &str) -> bool {
    stands(word, text)
}

fn any_word(text: &str, words: &[&str]) -> bool {
    words.iter().any(|word| has_word(text, word))
}

fn contains_any(text: &str, parts: &[&str]) -> bool {
    parts.iter().any(|part| text.contains(part))
}

/// A box that asks you to consent, acknowledge or sign: always yours.
fn is_consent(item: &Item, label: &str) -> bool {
    contains_any(
        label,
        &[
            "consent",
            "acknowledg",
            "signature",
            "i agree",
            "i certify",
            "i confirm",
            "i understand",
            "privacy policy",
            "privacy notice",
            "terms of",
            "attest",
        ],
    ) || (item.control == Control::Checkbox && !item.multiple)
}

/// The voluntary self-identification question a label asks, if it is one. None of these is ever written by a model. A
/// question that only mentions one of these words is not the standard box: it is left for you.
fn voluntary(label: &str) -> Option<Option<&'static str>> {
    if contains_any(label, &["transgender", "sexual orientation", "pronoun"]) {
        return Some(None);
    }
    let question = if label.contains("gender") {
        "gender"
    } else if contains_any(label, &["hispanic", "latino", "latina", "latinx"]) {
        "hispanic_or_latino"
    } else if any_word(label, &["race", "ethnicity", "racial"]) {
        "race"
    } else if label.contains("veteran") {
        "veteran_status"
    } else if label.contains("disability") {
        "disability"
    } else if contains_any(label, &["self-identif", "self identif"]) {
        return Some(None);
    } else {
        return None;
    };
    if !is_standard_voluntary(label) {
        return Some(None);
    }
    Some(Some(question))
}

/// The standard voluntary box's own wording: a bare topic, or a request or question that asks only for it ("Are you
/// Hispanic/Latino?", "Please identify your race", "Disability status"). A question about the candidate's situation
/// that names one of these words ("Will you require an accommodation for a disability?") is not the standard box.
fn is_standard_voluntary(label: &str) -> bool {
    /// The three headings that a form puts before its voluntary questions. Their topic is what the question asks.
    const HEADINGS: [&str; 3] = [
        "voluntary self-identification of race/ethnicity",
        "voluntary self-identification of gender and gender identity",
        "voluntary self-identification of veteran status",
    ];
    const LEADS: [&str; 14] = [
        "please identify if you ",
        "please identify your ",
        "please identify ",
        "please indicate if you ",
        "please indicate your ",
        "please select your ",
        "please specify your ",
        "select your ",
        "identify your ",
        "what is your ",
        "are you ",
        "do you identify as ",
        "do you have ",
        "is your ",
    ];
    const TOPICS: [&str; 16] = [
        "gender",
        "gender identity",
        "race",
        "race/ethnicity",
        "race / ethnicity",
        "ethnicity",
        "hispanic/latino",
        "hispanic or latino",
        "veteran",
        "protected veteran",
        "a protected veteran",
        "disability",
        "a disability",
        "an individual with a disability",
        "a person with a disability",
        "hispanic",
    ];
    let mut text = label.trim().trim_end_matches('?').trim();
    if let Some(open) = text.strip_suffix(')').and_then(|_| text.rfind('(')) {
        text = text[..open].trim();
    }
    if HEADINGS.contains(&text) {
        return true;
    }
    for lead in LEADS {
        if let Some(rest) = text.strip_prefix(lead) {
            text = rest.trim();
            break;
        }
    }
    let text = text.strip_suffix(" status").unwrap_or(text).trim();
    TOPICS.contains(&text)
}

/// The countries a label can name, each with the words that name it. `us` alone is read from the label as written, so
/// that the word "us" in "work with us" names nothing.
const COUNTRY_WORDS: [(&str, &[&str]); 15] = [
    (
        "US",
        &["united states", "u.s.", "usa", "u.s.a", "the states"],
    ),
    ("CA", &["canada"]),
    ("GB", &["united kingdom", "uk", "great britain"]),
    ("IN", &["india"]),
    ("DE", &["germany"]),
    ("FR", &["france"]),
    ("IE", &["ireland"]),
    ("AU", &["australia"]),
    ("NL", &["netherlands"]),
    ("SG", &["singapore"]),
    ("ES", &["spain"]),
    ("PL", &["poland"]),
    ("BR", &["brazil"]),
    ("MX", &["mexico"]),
    ("JP", &["japan"]),
];

/// The one country the label names. None when it names none or more than one.
pub fn country_named(label: &str) -> Option<&'static str> {
    let lower = plain(label);
    let upper_us = label
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| word == "US");
    let mut found = COUNTRY_WORDS
        .iter()
        .filter(|(code, names)| {
            (*code == "US" && upper_us) || names.iter().any(|name| stands(name, &lower))
        })
        .map(|(code, _)| *code);
    match (found.next(), found.next()) {
        (Some(code), None) => Some(code),
        _ => None,
    }
}

enum Authority {
    Authorized,
    Sponsorship(&'static str),
    /// Two things joined, or in the negative: yours.
    Unclear,
}

fn authority(label: &str) -> Option<Authority> {
    let sponsor = contains_any(label, &["sponsor", "visa"])
        && contains_any(
            label,
            &[
                "require",
                "need",
                "sponsorship",
                "will you",
                "now or in the future",
            ],
        );
    let authorized = contains_any(
        label,
        &[
            "authorized to work",
            "authorised to work",
            "authorization to work",
            "authorisation to work",
            "legally able to work",
            "legally eligible",
            "eligible to work",
            "right to work",
            "work authorization",
        ],
    );
    let negative = any_word(label, &["not", "without", "unable"]);
    match (authorized, sponsor) {
        (false, false) => None,
        (true, true) => Some(Authority::Unclear),
        _ if negative => Some(Authority::Unclear),
        (true, false) => Some(Authority::Authorized),
        (false, true) => {
            let now = has_word(label, "now") || has_word(label, "currently");
            let future = has_word(label, "future") || has_word(label, "will");
            Some(Authority::Sponsorship(match (now, future) {
                (true, false) => "sponsorship_now",
                (false, true) if !has_word(label, "now") => "sponsorship_future",
                _ => EITHER_SPONSORSHIP,
            }))
        }
    }
}

/// Ways a label asks the candidate to take what is sent. One may come first.
const ASKS: [&str; 13] = [
    "would you like to ",
    "would you like ",
    "would you be interested in ",
    "are you interested in ",
    "do you want to ",
    "do you want ",
    "do you wish to ",
    "i would like to ",
    "i want to ",
    "yes, ",
    "may we ",
    "can we ",
    "could we ",
];

/// The words of taking or sending it. One may follow.
const TAKES: [&str; 19] = [
    "receive ",
    "receiving ",
    "subscribe to ",
    "subscribe for ",
    "sign up for ",
    "sign up to ",
    "sign me up for ",
    "opt in to ",
    "opt-in to ",
    "opt into ",
    "join ",
    "joining ",
    "be added to ",
    "send you ",
    "send me ",
    "contact you with ",
    "contact you about ",
    "email you ",
    "email you about ",
];

/// Words that may stand between those and what is sent.
const FILLERS: [&str; 15] = [
    "our ",
    "the ",
    "a ",
    "an ",
    "occasional ",
    "future ",
    "regular ",
    "weekly ",
    "monthly ",
    "email ",
    "company ",
    "marketing and ",
    "marketing or ",
    "news and ",
    "news, ",
];

/// What a subscription sends.
const SENT: [&str; 18] = [
    "newsletter",
    "job alert",
    "talent community",
    "marketing email",
    "marketing e-mail",
    "marketing communication",
    "marketing message",
    "marketing material",
    "marketing update",
    "marketing information",
    "promotional email",
    "promotional communication",
    "promotional message",
    "promotional material",
    "job updates",
    "career updates",
    "updates about future job opportunities",
    "updates about future openings",
];

/// What may follow the thing sent. Any other word makes it part of something else ("our newsletter team").
const AFTER: [&str; 12] = [
    "about",
    "and",
    "or",
    "by",
    "for",
    "from",
    "of",
    "on",
    "so",
    "subscription",
    "to",
    "via",
];

fn after_one_of<'a>(text: &'a str, leads: &[&str]) -> Option<&'a str> {
    leads.iter().find_map(|lead| text.strip_prefix(lead))
}

/// Whether nothing but punctuation and these words is left of a label.
fn is_end(tail: &str) -> bool {
    tail.split(|c: char| !c.is_alphabetic())
        .all(|word| matches!(word, "" | "optional" | "subscription"))
}

/// A request to send the candidate marketing, a newsletter, job alerts or a subscription. The label must read as that
/// request from its first word: what is asked, then the words of taking it, then the thing. A question about the
/// candidate's experience, skills, ability or willingness that names one of these things reads otherwise, and so does any
/// wording not listed here: both are left.
fn is_marketing(label: &str) -> bool {
    let start = label.strip_prefix("please ").unwrap_or(label);
    let asked = after_one_of(start, &ASKS);
    let start = asked.unwrap_or(start);
    let joins = start.starts_with("join");
    let taken = after_one_of(start, &TAKES);
    let mut rest = taken.unwrap_or(start);
    while let Some(shorter) = after_one_of(rest, &FILLERS) {
        rest = shorter;
    }
    let Some(tail) = after_one_of(rest, &SENT) else {
        return false;
    };
    // What only a subscription is called. "Marketing communications" is also the name of a kind of work.
    let subscription =
        after_one_of(rest, &["newsletter", "job alert", "talent community"]).is_some();
    if (joins && !rest.starts_with("talent community"))
        || (asked.is_some() && taken.is_none() && !subscription)
    {
        return false;
    }
    // The rest of the word, such as a plural's "s".
    let tail = tail.trim_start_matches(char::is_alphabetic).trim_start();
    if is_end(tail) {
        return true;
    }
    // More may follow a request, but never a second question or a word about the candidate.
    (asked.is_some() || taken.is_some())
        && AFTER.contains(&tail.split(' ').next().unwrap_or_default())
        && !contains_any(
            tail,
            &[
                "experience",
                "skill",
                "willing",
                "comfortable",
                " able",
                "are you",
                "do you",
                "have you",
                "can you",
                "will you",
            ],
        )
}

/// The request to join a company's talent community, as the form words it: "Select 'Yes' to join Acme's Talent Community
/// ...". Returns the words after "Select 'Yes' to", which `is_marketing` reads. A talent community of another company is
/// not this job's, so it is None.
fn yes_to_join(label: &str, company: Option<&str>) -> Option<String> {
    let text = label
        .replace(['\u{2018}', '\u{2019}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"");
    let rest = ["select 'yes' to ", "select \"yes\" to ", "select yes to "]
        .iter()
        .find_map(|lead| text.strip_prefix(lead))?;
    let rest = rest.strip_prefix("join ")?;
    let Some(at) = rest.find("'s talent community") else {
        return Some(format!("join {rest}"));
    };
    let owner = plain(company?);
    if rest.get(..at)? != owner {
        return None;
    }
    Some(format!("join {}", rest.get(at + 3..)?))
}

/// The words that name the job's own country, which need no name: "in the country where this job is located" and the like.
const JOB_COUNTRY_WORDS: [&str; 6] = [
    "in the country where this job is located",
    "in the country where this role is located",
    "in the country of this job",
    "in the country of this role",
    "where this job is located",
    "where this role is located",
];

/// The words an accepted label is made of once the job's country phrase and "in the future" are taken out: the words of
/// asking about work authorization or sponsorship, and nothing that names a place. "in", "within", "throughout", "at" and
/// every place or company word are not among them, so a label with any of those names something and is left.
const AUTHORITY_WORDS: &[&str] = &[
    "a",
    "an",
    "are",
    "authorization",
    "authorisation",
    "authorized",
    "authorised",
    "be",
    "can",
    "currently",
    "do",
    "does",
    "eligible",
    "future",
    "h-1b",
    "h1b",
    "is",
    "legally",
    "need",
    "needs",
    "now",
    "or",
    "require",
    "requires",
    "sponsor",
    "sponsorship",
    "the",
    "to",
    "visa",
    "will",
    "work",
    "you",
];

/// Whether a label names no country, in its words or by a code, except the job's own country. The accepted wordings are
/// those of `AUTHORITY_WORDS`, with "in the country where this job is located" or its like; any other "in", "within" or
/// place or company word means a place is named.
fn names_job_country(label: &str) -> bool {
    let mut rest = label.to_string();
    for phrase in JOB_COUNTRY_WORDS {
        rest = rest.replace(phrase, " ");
    }
    rest = rest.replace("in the future", " ");
    let names_country = COUNTRY_WORDS
        .iter()
        .any(|(_, names)| names.iter().any(|name| stands(name, label)));
    let plain_words = rest
        .split(|c: char| !(c.is_alphanumeric() || c == '-'))
        .filter(|word| !word.is_empty())
        .all(|word| AUTHORITY_WORDS.contains(&word));
    !names_country && plain_words
}

/// What parts one place of a location from the next. Every other sign stays in its place, which then is not read.
const PLACE_BREAKS: [char; 5] = ['·', ';', '|', '\n', '\r'];

/// A location is a feed's text, which is untrusted. A longer one is not read.
const LOCATION_LIMIT: usize = 500;

/// Words that join two places or point away from one, so a town's name that holds one is not read.
const NOT_IN_A_TOWN: &[&str] = &[
    "and",
    "also",
    "either",
    "except",
    "excluding",
    "from",
    "hybrid",
    "in",
    "near",
    "not",
    "or",
    "outside",
    "plus",
    "remote",
    "then",
    "to",
    "versus",
    "via",
    "vs",
    "with",
    "within",
];

/// Countries and parts of the world that `COUNTRY_WORDS` does not list, and words for anywhere. None is read as a town,
/// so "Israel, NY" is not a place in New York. Georgia and Jersey are left out for New Jersey and Jersey City.
#[rustfmt::skip]
const NOT_A_TOWN: &[&str] = &[
    "afghanistan", "africa", "albania", "algeria", "america", "americas", "andorra", "angola", "anywhere", "apac",
    "argentina", "armenia", "asia", "austria", "azerbaijan", "bahamas", "bahrain", "balkans", "baltics",
    "bangladesh", "barbados", "belarus", "belgium", "belize", "benelux", "benin", "bermuda", "bhutan", "bolivia",
    "bosnia", "botswana", "brunei", "bulgaria", "burkina faso", "burundi", "cambodia", "cameroon", "caribbean",
    "cee", "chad", "chile", "china", "colombia", "comoros", "congo", "costa rica", "croatia", "cuba", "cyprus",
    "czechia", "czech republic", "dach", "denmark", "djibouti", "dominica", "dominican republic", "ecuador",
    "egypt", "el salvador", "emea", "england", "eritrea", "estonia", "eswatini", "ethiopia", "eu", "europe",
    "fiji", "finland", "gabon", "gambia", "gcc", "ghana", "global", "globally", "greece", "grenada", "guatemala",
    "guinea", "guyana", "haiti", "holland", "honduras", "hong kong", "hungary", "iceland", "indonesia",
    "international", "iran", "iraq", "israel", "italy", "ivory coast", "jamaica", "jordan", "kazakhstan", "kenya",
    "kiribati", "korea", "kosovo", "ksa", "kuwait", "kyrgyzstan", "laos", "latam", "latin america", "latvia",
    "lebanon", "lesotho", "liberia", "libya", "liechtenstein", "lithuania", "luxembourg", "macau", "madagascar",
    "malawi", "malaysia", "maldives", "mali", "malta", "mauritania", "mauritius", "mena", "middle east",
    "moldova", "monaco", "mongolia", "montenegro", "morocco", "mozambique", "myanmar", "namibia", "nauru",
    "nepal", "new zealand", "nicaragua", "niger", "nigeria", "nordics", "north america", "north korea",
    "north macedonia", "northern ireland", "norway", "oceania", "oman", "overseas", "pakistan", "palau",
    "palestine", "panama", "papua new guinea", "paraguay", "peru", "philippines", "portugal", "prc",
    "puerto rico", "qatar", "romania", "russia", "rwanda", "samoa", "san marino", "saudi arabia",
    "scandinavia", "scotland", "senegal", "serbia", "seychelles", "sierra leone", "slovakia", "slovenia",
    "somalia", "south africa", "south america", "south korea", "south sudan", "sri lanka", "sudan", "suriname",
    "sweden", "switzerland", "syria", "taiwan", "tajikistan", "tanzania", "thailand", "togo", "tonga", "trinidad",
    "tunisia", "turkey", "turkiye", "turkmenistan", "tuvalu", "uae", "uganda", "ukraine",
    "united arab emirates", "uruguay", "uzbekistan", "vanuatu", "vatican", "venezuela", "vietnam", "wales",
    "worldwide", "yemen", "zambia", "zimbabwe",
];

/// A city and a state's code that a foreign city is written with too: WA is also Western Australia, MI also Milan's
/// province.
const FOREIGN_CODES: &[(&str, &str)] = &[
    ("amsterdam", "NH"),
    ("darwin", "NT"),
    ("fremantle", "WA"),
    ("milan", "MI"),
    ("perth", "WA"),
];

/// Cities outside the United States, each with its country. Beside another country, or beside a state whose name is
/// also a city's, one of these may be a second place.
const WORLD_CITIES: &[(&str, &str)] = &[
    ("amsterdam", "NL"),
    ("bangalore", "IN"),
    ("barcelona", "ES"),
    ("beijing", "CN"),
    ("bengaluru", "IN"),
    ("berlin", "DE"),
    ("brussels", "BE"),
    ("copenhagen", "DK"),
    ("delhi", "IN"),
    ("dubai", "AE"),
    ("dublin", "IE"),
    ("gurgaon", "IN"),
    ("hong kong", "HK"),
    ("hyderabad", "IN"),
    ("lisbon", "PT"),
    ("london", "GB"),
    ("madrid", "ES"),
    ("melbourne", "AU"),
    ("milan", "IT"),
    ("montreal", "CA"),
    ("mumbai", "IN"),
    ("munich", "DE"),
    ("oslo", "NO"),
    ("ottawa", "CA"),
    ("paris", "FR"),
    ("prague", "CZ"),
    ("pune", "IN"),
    ("rome", "IT"),
    ("sao paulo", "BR"),
    ("seoul", "KR"),
    ("shanghai", "CN"),
    ("stockholm", "SE"),
    ("sydney", "AU"),
    ("tel aviv", "IL"),
    ("tokyo", "JP"),
    ("toronto", "CA"),
    ("vancouver", "CA"),
    ("vienna", "AT"),
    ("warsaw", "PL"),
    ("zurich", "CH"),
];

/// The job's country: the one country that every place of its location is in. A location is read only when every part
/// of it is positively understood (`place_country`). Any sign or word that is not accounted for, such as a dash, "/",
/// "&", "or", "to" or a bracket, leaves the job with no country, and the question to the person. "Remote" and "Hybrid"
/// say nothing about the country.
pub fn job_country(location: &str, targets: &[String]) -> Option<&'static str> {
    if location.len() > LOCATION_LIMIT {
        return None;
    }
    let mut found: Option<&'static str> = None;
    for place in location.split(PLACE_BREAKS) {
        let parts: Vec<&str> = place
            .split(',')
            .map(without_work_mode)
            .filter(|part| !part.is_empty())
            .collect();
        if parts.is_empty() {
            continue;
        }
        let country = place_country(&parts, targets)?;
        if found.is_some_and(|other| other != country) {
            return None;
        }
        found = Some(country);
    }
    found
}

/// A part without "Remote" or "Hybrid" at its start or end: "Remote - US", "US (Remote)", "Remote (US)".
fn without_work_mode(part: &str) -> &str {
    const DASHES: [char; 4] = ['-', '\u{2013}', '\u{2014}', '\u{2212}'];
    let apart = |c: char| c.is_whitespace() || DASHES.contains(&c);
    let mut rest = part.trim();
    loop {
        let before = rest;
        for mode in ["remote", "hybrid"] {
            if rest.eq_ignore_ascii_case(mode) {
                return "";
            }
            if let Some((head, tail)) = rest.split_at_checked(mode.len())
                && head.eq_ignore_ascii_case(mode)
                && tail.starts_with(apart)
            {
                let tail = tail.trim_start_matches(apart);
                rest = tail
                    .strip_prefix('(')
                    .and_then(|inner| inner.strip_suffix(')'))
                    .unwrap_or(tail)
                    .trim();
            }
            if let Some(at) = rest.len().checked_sub(mode.len())
                && let Some((head, tail)) = rest.split_at_checked(at)
                && tail.eq_ignore_ascii_case(mode)
                && head.ends_with(apart)
            {
                rest = head.trim_end_matches(apart);
            }
            let bracketed = ["(remote)", "(hybrid)"];
            if let Some(at) = rest.len().checked_sub(mode.len() + 2)
                && let Some((head, tail)) = rest.split_at_checked(at)
                && bracketed.iter().any(|word| tail.eq_ignore_ascii_case(word))
            {
                rest = head.trim_end();
            }
        }
        if rest == before {
            return rest;
        }
    }
}

/// The country that a whole part names. "US" and "CAN" count only in capitals.
fn country_part(part: &str) -> Option<&'static str> {
    let lower = plain(part);
    match part {
        "US" | "U.S" => return Some("US"),
        "CAN" => return Some("CA"),
        _ => {}
    }
    if lower == "united states of america" {
        return Some("US");
    }
    COUNTRY_WORDS
        .iter()
        .find(|(_, names)| names.contains(&lower.as_str()))
        .map(|(code, _)| *code)
}

/// A state or province that a whole part names.
struct State {
    country: &'static str,
    /// Its code, when the part is the code and not the name.
    code: Option<String>,
    name: String,
}

fn state_part(part: &str) -> Option<State> {
    let code = part.replace('.', "");
    if let Some(country) = state_code_country(&code) {
        return Some(State {
            country,
            code: Some(code),
            name: String::new(),
        });
    }
    let name = plain(part);
    state_name_country(&name).map(|country| State {
        country,
        code: None,
        name,
    })
}

/// Whether a part can be a town's name: a few words that join nothing and name no country or second city.
fn is_town(part: &str) -> bool {
    let lower = plain(part);
    let words: Vec<&str> = lower.split(' ').collect();
    let dotless = lower.replace('.', "");
    words.len() <= 4
        && !NOT_A_TOWN
            .iter()
            .any(|name| stands(name, &lower) || stands(name, &dotless))
        && !COUNTRY_WORDS
            .iter()
            .any(|(_, names)| names.contains(&dotless.as_str()))
        && country_part(part).is_none()
        // "US" and "CAN" beside other words, which `COUNTRY_WORDS` does not list.
        && !part.split([' ', '.']).any(|word| matches!(word, "US" | "CAN"))
        && !words
            .iter()
            .any(|word| NOT_IN_A_TOWN.contains(&word.trim_matches('.')))
        && !COUNTRY_WORDS
            .iter()
            .any(|(_, names)| names.iter().any(|name| stands(name, &lower)))
        && !WORLD_CITIES
            .iter()
            .any(|(city, _)| lower != *city && stands(city, &lower))
}

/// Whether a part that stands where a town does is a state, province or known city of another country, as in
/// "TX, ON" or "New York, ON": two places.
fn place_of_another(part: &str, country: &str) -> bool {
    state_part(part)
        .map(|state| state.country)
        .or_else(|| known_place_country(&plain(part)))
        .is_some_and(|other| other != country)
}

/// Whether the part is a world city that is not in this country.
fn city_elsewhere(part: &str, country: &str) -> bool {
    let lower = plain(part);
    WORLD_CITIES
        .iter()
        .any(|(city, home)| lower == *city && *home != country)
}

/// The country of one place, from its parts between commas. The shapes read are a country, a state or a known city
/// alone; "Town, State", "Town, Country", "State, Country" and "Country, State"; and "Town, State, Country" either way
/// round. Every other shape is not understood.
fn place_country(parts: &[&str], targets: &[String]) -> Option<&'static str> {
    let written = |part: &&str| {
        part.chars()
            // Latin letters only: other scripts have letters that look like separators.
            .all(|c| {
                c.is_ascii_alphabetic()
                    || matches!(c, '\u{c0}'..='\u{1bf}' | ' ' | '.' | '\'' | '\u{2019}')
            })
    };
    if !parts.iter().all(written) {
        return None;
    }
    match *parts {
        [only] => country_part(only).or_else(|| match state_part(only) {
            // "Georgia" alone is as much the country.
            Some(state) if state.name == "georgia" => None,
            Some(state) if state.code.as_deref().is_some_and(is_country_code) => None,
            Some(state) => Some(state.country),
            None => known_place_country(&plain(only)),
        }),
        [first, last] => match (country_part(last), state_part(last)) {
            (Some(country), _) => match state_part(first) {
                Some(state) => (state.country == country).then_some(country),
                // Any other name may be a second place, so only a city known to be there counts: "London, United
                // Kingdom" and not "Nairobi, US".
                None => {
                    let lower = plain(first);
                    (known_place_country(&lower) == Some(country)
                        || WORLD_CITIES.contains(&(lower.as_str(), country)))
                    .then_some(country)
                }
            },
            (None, Some(state)) => town_and_state(first, &state, targets),
            (None, None) => None,
        },
        [first, middle, last] => {
            let state = state_part(middle)?;
            // "Toronto, Ontario, CA" ends with Canada's code.
            let end =
                country_part(last).or((last == "CA" && state.country == "CA").then_some("CA"));
            let (country, town) = match end {
                Some(country) => (country, first),
                None => (country_part(first)?, last),
            };
            (state.country == country && is_town(town) && !place_of_another(town, country))
                .then_some(country)
        }
        _ => None,
    }
}

/// "Town, State" or "Country, State".
fn town_and_state(first: &str, state: &State, targets: &[String]) -> Option<&'static str> {
    if let Some(country) = country_part(first) {
        return (state.country == country).then_some(country);
    }
    if !is_town(first) || place_of_another(first, state.country) {
        return None;
    }
    let town = plain(first);
    if let Some(code) = state.code.as_deref() {
        if FOREIGN_CODES.contains(&(town.as_str(), code)) {
            return None;
        }
        // A saved city counts alone or with this state or country: a saved "Berlin, Germany" says nothing of DE.
        let targeted = targets.iter().any(|target| {
            let mut parts = target.split(',').map(str::trim);
            plain(parts.next().unwrap_or_default()) == town
                && parts.all(|part| {
                    part.eq_ignore_ascii_case(code)
                        || country_part(part) == Some(state.country)
                        || state_name_code(&plain(part)) == Some(code)
                })
        });
        return (!is_country_code(code) || targeted).then_some(state.country);
    }
    // A name can be a second place: "London, New York", "Tbilisi, Georgia".
    let second_place = state.name == "georgia"
        || (matches!(
            state.name.as_str(),
            "new york" | "new york city" | "washington"
        ) && city_elsewhere(first, state.country));
    (!second_place).then_some(state.country)
}

/// The job's country for an authority or sponsorship question whose label names none, when the label says the job's.
fn job_country_of(label: &str, context: &Context<'_>) -> Option<&'static str> {
    if !names_job_country(label) {
        return None;
    }
    let targets: Vec<String> = match reply_of(context, "target_locations", None) {
        Some(Reply::Answered { values }) => values.clone(),
        _ => Vec::new(),
    };
    let country = job_country(context.location?, &targets)?;
    // A US visa is no answer for a job that is not in the United States.
    let us_visa = contains_any(label, &["h-1b", "h1b"]);
    (!us_visa || country == "US").then_some(country)
}

/// A school box's own name, for the school menu. Only the labels a form uses for the school.
fn is_school(label: &str) -> bool {
    matches!(
        label,
        "school"
            | "school name"
            | "university"
            | "university name"
            | "college"
            | "school or university"
    )
}

/// The school of the first education entry that has one.
fn school_name(details: &Details) -> Option<&str> {
    details
        .education
        .iter()
        .find_map(|entry| part(&entry.school))
}

/// The school box: typed from the profile, and the one option with that exact name is chosen. A menu with options
/// already shown is answered from them when exactly one is the name, and otherwise the name is typed and searched.
fn school(item: &Item, details: &Details) -> Decision {
    let leave = Decision::Leave {
        source: Source::Profile,
        why: Why::NoAnswer,
    };
    let Some(name) = school_name(details) else {
        return leave;
    };
    match item.control {
        Control::Input => Decision::Place {
            source: Source::Profile,
            value: Value::Text {
                text: name.to_string(),
                compare: Compare::Exact,
            },
        },
        Control::Combobox if item.options.is_empty() => Decision::Place {
            source: Source::Profile,
            value: Value::Exact {
                query: name.to_string(),
                name: name.to_string(),
            },
        },
        Control::Combobox => {
            let mut found = item
                .options
                .iter()
                .filter(|option| plain(option) == plain(name));
            match (found.next(), found.next()) {
                (Some(option), None) => Decision::Place {
                    source: Source::Profile,
                    value: Value::Choose(vec![option.clone()]),
                },
                // The options shown do not name the school, or name it twice: the name is typed, and the search chooses
                // the one result with that whole name, or none.
                _ => Decision::Place {
                    source: Source::Profile,
                    value: Value::Exact {
                        query: name.to_string(),
                        name: name.to_string(),
                    },
                },
            }
        }
        _ => leave,
    }
}

/// The things a follow-up box names, when its label is one: "If you chose Braze Employee, Conference / Event / Career
/// Fair, or Other, please specify here:" names three.
fn follow_up_names(item: &Item) -> Option<Vec<String>> {
    let label = lower_label(&item.label);
    let rest = label.strip_prefix("if you chose ")?;
    let (named, _) = rest.split_once(", please specify")?;
    let names: Vec<String> = named
        .split(", ")
        .map(|name| name.strip_prefix("or ").unwrap_or(name).trim().to_string())
        .filter(|name| !name.is_empty())
        .collect();
    (!names.is_empty()).then_some(names)
}

/// The nearest earlier menu before a follow-up box whose options hold every named thing.
fn follow_up_menu(items: &[Item], at: usize, names: &[String]) -> Option<usize> {
    (0..at).rev().find(|&j| {
        names
            .iter()
            .all(|name| items[j].options.iter().any(|option| plain(option) == *name))
    })
}

/// Whether a decision chose some options, and none of them is a named thing. Only a choice that code placed counts:
/// anything else is unsure, so the box stays counted.
fn chose_none_of(decision: &Decision, names: &[String]) -> bool {
    match decision {
        Decision::Place {
            value: Value::Choose(chosen),
            ..
        } => !chosen.is_empty() && chosen.iter().all(|option| !names.contains(&plain(option))),
        _ => false,
    }
}

/// Whether the nearest earlier menu that has every named thing as an option chose none of them.
fn earlier_excludes(items: &[Item], decisions: &[Decision], at: usize, names: &[String]) -> bool {
    follow_up_menu(items, at, names)
        .is_some_and(|earlier| chose_none_of(&decisions[earlier], names))
}

/// Judges each follow-up box that is "not needed" again, from what the form finally holds. `in_form[j]` says that field
/// `j` is filled and passed the check. A box stays not needed only while the nearest menu that its condition names is in
/// the form and chose none of the named things. Any other box is left for the person, as a box that is unsure is.
pub fn settle_follow_ups(items: &[Item], decisions: &mut [Decision], in_form: &[bool]) {
    for at in 0..items.len().min(decisions.len()) {
        if !matches!(
            decisions.get(at),
            Some(Decision::Leave {
                why: Why::NotNeeded,
                ..
            })
        ) {
            continue;
        }
        let Some(names) = items.get(at).and_then(follow_up_names) else {
            continue;
        };
        let holds = follow_up_menu(items, at, &names).is_some_and(|earlier| {
            in_form.get(earlier) == Some(&true) && chose_none_of(&decisions[earlier], &names)
        });
        if !holds {
            decisions[at] = Decision::Leave {
                source: Source::You,
                why: Why::OnlyYou,
            };
        }
    }
}

fn is_how_heard(label: &str) -> bool {
    contains_any(
        label,
        &[
            "how did you hear",
            "how did you initially hear",
            "how did you find",
            "how did you learn about",
            "where did you hear",
        ],
    )
}

/// The option that means the company's own careers site, when exactly one does.
fn careers_option(options: &[String], company: Option<&str>) -> Option<String> {
    let company = plain(company.unwrap_or_default());
    let mut found = options.iter().filter(|option| {
        let text = plain(option);
        let careers =
            text.contains("career") && !contains_any(&text, &["fair", "advisor", "coach"]);
        let site = contains_any(&text, &["website", "web site", " site", ".com"])
            && (contains_any(&text, &["company", "our "])
                || (!company.is_empty() && stands(&company, &text)));
        careers || site
    });
    match (found.next(), found.next()) {
        (Some(option), None) => Some(option.clone()),
        _ => None,
    }
}

/// What an option of a saved question means, when its words say so plainly. `declined` is "prefer not to say".
pub fn code_meaning(question: &str, option: &str) -> Option<&'static str> {
    let text = plain(option);
    if contains_any(
        &text,
        &[
            "decline",
            "prefer not",
            "wish to answer",
            "want to answer",
            "not to answer",
            "not to disclose",
            "not to say",
        ],
    ) {
        return Some("declined");
    }
    let first = text.split(|c: char| !c.is_alphanumeric()).next();
    match question {
        "gender" => {
            if contains_any(&text, &["non-binary", "nonbinary", "non binary"]) {
                Some("non_binary")
            } else if any_word(&text, &["female", "woman"]) {
                Some("female")
            } else if any_word(&text, &["male", "man"]) {
                Some("male")
            } else {
                None
            }
        }
        "race" => [
            ("american_indian_or_alaska_native", "american indian"),
            ("black_or_african_american", "black"),
            (
                "native_hawaiian_or_other_pacific_islander",
                "native hawaiian",
            ),
            ("two_or_more", "two or more"),
            ("asian", "asian"),
            ("white", "white"),
        ]
        .into_iter()
        .find(|(_, words)| has_word(&text, words))
        .map(|(value, _)| value),
        "veteran_status" => {
            if contains_any(&text, &["not a protected veteran", "not a veteran"]) {
                Some("no")
            } else if text.contains("identify as one or more") || first == Some("yes") {
                Some("yes")
            } else if first == Some("no") {
                Some("no")
            } else {
                None
            }
        }
        _ => match first {
            Some("yes") => Some("yes"),
            Some("no") => Some("no"),
            _ => None,
        },
    }
}

fn question_of(id: &str) -> Option<&'static Question> {
    QUESTIONS.iter().find(|question| question.id == id)
}

fn reply_of<'a>(context: &Context<'a>, question: &str, country: Option<&str>) -> Option<&'a Reply> {
    context
        .answers
        .iter()
        .find(|(key, _)| key.question.id == question && key.country == country)
        .map(|(_, reply)| reply)
}

/// The saved reply a question needs. Sponsorship for now or later is "yes" if either saved answer is yes, "no" only if
/// both are no, and declined only if both are declined.
fn saved_reply(context: &Context<'_>, question: &str, country: Option<&str>) -> Option<Reply> {
    if question != EITHER_SPONSORSHIP {
        return reply_of(context, question, country).cloned();
    }
    let now = reply_of(context, "sponsorship_now", country);
    let future = reply_of(context, "sponsorship_future", country);
    let says = |reply: Option<&Reply>, word: &str| matches!(reply, Some(Reply::Answered { values }) if values.iter().any(|v| v == word));
    if says(now, "yes") || says(future, "yes") {
        Some(Reply::Answered {
            values: vec!["yes".to_string()],
        })
    } else if says(now, "no") && says(future, "no") {
        Some(Reply::Answered {
            values: vec!["no".to_string()],
        })
    } else if matches!(now, Some(Reply::Declined {})) && matches!(future, Some(Reply::Declined {}))
    {
        Some(Reply::Declined {})
    } else {
        None
    }
}

/// What a model said each option means: the option's index from 0 and a value.
pub type Meanings<'a> = &'a [(usize, String)];

/// Picks what a saved question's answer comes to in this field (docs/adr/0046-application-answers.md). Code's own reading
/// of an option wins over a model's. No answer for one country or question fills another.
pub fn saved(
    item: &Item,
    context: &Context<'_>,
    question: &str,
    country: Option<&str>,
    meanings: Meanings<'_>,
) -> Decision {
    let leave = |why| Decision::Leave {
        source: Source::SavedAnswer,
        why,
    };
    let either = question == EITHER_SPONSORSHIP;
    let listed = question_of(if either { "sponsorship_now" } else { question });
    let Some(listed) = listed else {
        return leave(Why::NoAnswer);
    };
    let Some(reply) = saved_reply(context, question, country) else {
        return leave(Why::NoAnswer);
    };
    let text_answer = matches!(listed.kind, AnswerKind::Text | AnswerKind::List);
    if item.options.is_empty() {
        // Only a text answer may be typed, and a yes or no question with a box stays yours.
        return match reply {
            Reply::Answered { values }
                if text_answer
                    && matches!(item.control, Control::Input | Control::Textarea)
                    && values.len() == 1 =>
            {
                Decision::Place {
                    source: Source::SavedAnswer,
                    value: Value::Text {
                        text: values.into_iter().next().unwrap_or_default(),
                        compare: Compare::Exact,
                    },
                }
            }
            _ => leave(Why::NoOption),
        };
    }
    let base = if either { "sponsorship_now" } else { question };
    let means = |index: usize, option: &str| -> Option<String> {
        if text_answer {
            return None;
        }
        code_meaning(base, option)
            .map(ToString::to_string)
            .or_else(|| {
                meanings
                    .iter()
                    .find(|(at, _)| *at == index)
                    .map(|(_, value)| value.clone())
            })
    };
    let only = |wanted: &str| -> Option<String> {
        let mut found = item.options.iter().enumerate().filter(|(index, option)| {
            if text_answer {
                plain(option) == plain(wanted)
            } else {
                means(*index, option).as_deref() == Some(wanted)
            }
        });
        match (found.next(), found.next()) {
            (Some((_, option)), None) => Some(option.clone()),
            _ => None,
        }
    };
    let chosen = match reply {
        Reply::Declined {} => {
            let mut found = item.options.iter().enumerate().filter(|(index, option)| {
                code_meaning(base, option) == Some("declined")
                    || means(*index, option).as_deref() == Some("declined")
            });
            match (found.next(), found.next()) {
                (Some((_, option)), None) => Some(vec![option.clone()]),
                _ => None,
            }
        }
        Reply::Answered { values } => {
            if values.len() > 1 && !item.multiple {
                None
            } else {
                values.iter().map(|value| only(value)).collect()
            }
        }
    };
    match chosen {
        Some(options) if !options.is_empty() => Decision::Place {
            source: Source::SavedAnswer,
            value: Value::Choose(options),
        },
        _ => leave(Why::NoOption),
    }
}

/// US state codes and names, so that "IL" and "Illinois" are one place.
const STATES: [(&str, &str); 51] = [
    ("al", "alabama"),
    ("ak", "alaska"),
    ("az", "arizona"),
    ("ar", "arkansas"),
    ("ca", "california"),
    ("co", "colorado"),
    ("ct", "connecticut"),
    ("de", "delaware"),
    ("dc", "district of columbia"),
    ("fl", "florida"),
    ("ga", "georgia"),
    ("hi", "hawaii"),
    ("id", "idaho"),
    ("il", "illinois"),
    ("in", "indiana"),
    ("ia", "iowa"),
    ("ks", "kansas"),
    ("ky", "kentucky"),
    ("la", "louisiana"),
    ("me", "maine"),
    ("md", "maryland"),
    ("ma", "massachusetts"),
    ("mi", "michigan"),
    ("mn", "minnesota"),
    ("ms", "mississippi"),
    ("mo", "missouri"),
    ("mt", "montana"),
    ("ne", "nebraska"),
    ("nv", "nevada"),
    ("nh", "new hampshire"),
    ("nj", "new jersey"),
    ("nm", "new mexico"),
    ("ny", "new york"),
    ("nc", "north carolina"),
    ("nd", "north dakota"),
    ("oh", "ohio"),
    ("ok", "oklahoma"),
    ("or", "oregon"),
    ("pa", "pennsylvania"),
    ("ri", "rhode island"),
    ("sc", "south carolina"),
    ("sd", "south dakota"),
    ("tn", "tennessee"),
    ("tx", "texas"),
    ("ut", "utah"),
    ("vt", "vermont"),
    ("va", "virginia"),
    ("wa", "washington"),
    ("wv", "west virginia"),
    ("wi", "wisconsin"),
    ("wy", "wyoming"),
];

/// The names one country may be written as.
fn country_names(country: &str) -> Vec<String> {
    let lower = plain(country);
    let us = [
        "us",
        "usa",
        "u.s.",
        "u.s.a.",
        "united states",
        "united states of america",
    ];
    if us.contains(&lower.as_str()) {
        us.iter().map(ToString::to_string).collect()
    } else if ["uk", "gb", "united kingdom"].contains(&lower.as_str()) {
        vec!["united kingdom".to_string(), "uk".to_string()]
    } else {
        vec![lower]
    }
}

fn region_names(region: &str) -> Vec<String> {
    let lower = plain(region);
    let mut names = vec![lower.clone()];
    for (code, name) in STATES {
        if lower == code {
            names.push(name.to_string());
        } else if lower == name {
            names.push(code.to_string());
        }
    }
    names
}

fn part(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
}

fn location(item: &Item, details: &Details) -> Decision {
    let leave = Decision::Leave {
        source: Source::Profile,
        why: Why::NoAnswer,
    };
    let address = &details.address;
    let Some(city) = part(&address.city) else {
        return leave;
    };
    let region = part(&address.region);
    let country = part(&address.country);
    let mut groups = vec![vec![city.to_string()]];
    if let Some(region) = region {
        groups.push(region_names(region));
    }
    if let Some(country) = country {
        let mut names = country_names(country);
        names.insert(0, country.to_string());
        names.dedup();
        groups.push(names);
    }
    if matches!(item.control, Control::Select | Control::Combobox) && !item.options.is_empty() {
        return match unique_city_option(item, city, region, country) {
            Some(option) => Decision::Place {
                source: Source::Profile,
                value: Value::Choose(vec![option]),
            },
            None if item.control == Control::Combobox => Decision::Place {
                source: Source::Profile,
                value: Value::Search {
                    query: city.to_string(),
                    retry: region.map(|region| format!("{city} {region}")),
                    matches: groups,
                },
            },
            None => Decision::Leave {
                source: Source::Profile,
                why: Why::NoOption,
            },
        };
    }
    let value = if item.control == Control::Combobox {
        Value::Search {
            query: city.to_string(),
            retry: region.map(|region| format!("{city} {region}")),
            matches: groups,
        }
    } else if matches!(item.control, Control::Input) {
        let parts: Vec<&str> = [Some(city), region, country]
            .into_iter()
            .flatten()
            .collect();
        Value::Text {
            text: parts.join(", "),
            compare: Compare::Exact,
        }
    } else {
        return leave;
    };
    Decision::Place {
        source: Source::Profile,
        value,
    }
}

/// The one option that is the city, when exactly one is. A bare city name matches only as that city. An option with
/// commas uses the same city, region and country parts as a search, and a part the option does not hold is not required.
fn unique_city_option(
    item: &Item,
    city: &str,
    region: Option<&str>,
    country: Option<&str>,
) -> Option<String> {
    let mut found = item
        .options
        .iter()
        .filter(|option| option_is_city(option, city, region, country));
    match (found.next(), found.next()) {
        (Some(option), None) => Some(option.clone()),
        _ => None,
    }
}

fn option_is_city(option: &str, city: &str, region: Option<&str>, country: Option<&str>) -> bool {
    let parts: Vec<String> = option
        .split(',')
        .map(plain)
        .filter(|part| !part.is_empty())
        .collect();
    let Some(first) = parts.first() else {
        return false;
    };
    if *first != plain(city) {
        return false;
    }
    if parts.len() == 1 {
        return true;
    }
    let rest = &parts[1..];
    if let Some(region) = region {
        let names = region_names(region);
        let held = rest
            .iter()
            .any(|part| names.contains(part) || is_state_name(part));
        if held && !rest.iter().any(|part| names.contains(part)) {
            return false;
        }
    }
    if let Some(country) = country {
        let names = country_names(country);
        let leftover: Vec<&String> = rest
            .iter()
            .filter(|part| {
                region.is_none_or(|region| {
                    let names = region_names(region);
                    !names.contains(*part) && !is_state_name(part)
                })
            })
            .collect();
        if !leftover.is_empty() && !leftover.iter().any(|part| names.contains(*part)) {
            return false;
        }
    }
    true
}

fn is_state_name(part: &str) -> bool {
    STATES
        .iter()
        .any(|(code, name)| *code == part || *name == part)
}

/// A location combobox that showed options, none of which was the unique city: after a search that finds nothing, the
/// Writer may still answer from those options, as it could when such a box was Asked.
pub fn asks_after_location_search(item: &Item) -> bool {
    let label = lower_label(&item.label);
    item.control == Control::Combobox && !item.options.is_empty() && is_location(item, &label)
}

fn country_menu(item: &Item, details: &Details) -> Decision {
    let leave = Decision::Leave {
        source: Source::Profile,
        why: Why::NoAnswer,
    };
    let Some(country) = part(&details.address.country) else {
        return leave;
    };
    let names = country_names(country);
    let mut found = item.options.iter().filter(|option| {
        // A phone country menu writes "United States +1".
        let name = option.split(['+', '(']).next().unwrap_or_default();
        names.contains(&plain(name))
    });
    match (found.next(), found.next()) {
        (Some(option), None) => Decision::Place {
            source: Source::Profile,
            value: Value::Choose(vec![option.clone()]),
        },
        _ => Decision::Leave {
            source: Source::Profile,
            why: Why::NoOption,
        },
    }
}

fn is_city_label(label: &str) -> bool {
    ["location", "location (city)", "city", "current location"].contains(&label)
}

fn is_location(item: &Item, label: &str) -> bool {
    item.id.as_deref() == Some("candidate-location")
        || is_city_label(label)
        || (is_address_label(label) && matches!(item.control, Control::Combobox | Control::Select))
}

/// Labels a form uses for the street or the whole address. A longer question that merely contains "address" is not one.
fn is_address_label(label: &str) -> bool {
    [
        "address",
        "street",
        "street address",
        "address line 1",
        "address 1",
        "home address",
        "current address",
        "mailing address",
    ]
    .contains(&label)
}

fn is_street_only_label(label: &str) -> bool {
    ["street", "street address", "address line 1", "address 1"].contains(&label)
}

fn is_postal_label(label: &str) -> bool {
    ["postal code", "zip", "zip code"].contains(&label)
}

fn has_city_field(items: &[Item]) -> bool {
    items.iter().any(|item| {
        let label = lower_label(&item.label);
        item.id.as_deref() == Some("candidate-location") || is_city_label(&label)
    })
}

fn leave_profile() -> Decision {
    Decision::Leave {
        source: Source::Profile,
        why: Why::NoAnswer,
    }
}

fn place_text(text: String) -> Decision {
    Decision::Place {
        source: Source::Profile,
        value: Value::Text {
            text,
            compare: Compare::Exact,
        },
    }
}

fn street_text(item: &Item, details: &Details, whole_address: bool) -> Decision {
    if !matches!(item.control, Control::Input | Control::Textarea) {
        return leave_profile();
    }
    let Some(street) = part(&details.address.street) else {
        return leave_profile();
    };
    if !whole_address {
        return place_text(street.to_string());
    }
    let parts: Vec<&str> = [
        Some(street),
        part(&details.address.city),
        part(&details.address.region),
        part(&details.address.postal_code),
    ]
    .into_iter()
    .flatten()
    .collect();
    place_text(parts.join(", "))
}

fn postal_code(item: &Item, details: &Details) -> Decision {
    if item.control != Control::Input {
        return leave_profile();
    }
    match part(&details.address.postal_code) {
        Some(code) => place_text(code.to_string()),
        None => leave_profile(),
    }
}

/// What code does with each field, in page order.
pub fn decide(items: &[Item], context: &Context<'_>) -> Vec<Decision> {
    let fields: Vec<FormField<'_>> = items
        .iter()
        .map(|item| FormField {
            key: &item.key,
            id: item.id.as_deref(),
            label: &item.label,
            kind: item.kind,
        })
        .collect();
    let contacts = plan(&fields, context.details);
    let city_field = has_city_field(items);
    let mut decisions: Vec<Decision> = items
        .iter()
        .map(|item| {
            if let Some(value) = contacts.values.iter().find(|value| value.key == item.key) {
                return Decision::Place {
                    source: Source::Profile,
                    value: Value::Text {
                        text: value.value.clone(),
                        compare: value.compare,
                    },
                };
            }
            decide_one(item, context, city_field)
        })
        .collect();
    for at in 0..items.len() {
        let Some(item) = items.get(at) else {
            continue;
        };
        let Some(names) = follow_up_names(item) else {
            continue;
        };
        let unsure = matches!(
            decisions.get(at),
            Some(
                Decision::Ask
                    | Decision::Leave {
                        why: Why::OnlyYou,
                        ..
                    }
            )
        );
        if unsure && !item.required && earlier_excludes(items, &decisions, at, &names) {
            decisions[at] = Decision::Leave {
                source: Source::Rule,
                why: Why::NotNeeded,
            };
        }
    }
    decisions
}

fn decide_one(item: &Item, context: &Context<'_>, city_field: bool) -> Decision {
    let label = lower_label(&item.label);
    let yours = |source| Decision::Leave {
        source,
        why: Why::OnlyYou,
    };
    if item.options.len() > MAX_OPTIONS {
        return Decision::Leave {
            source: Source::You,
            why: Why::TooManyOptions,
        };
    }
    if item.kind == Kind::File {
        let resume =
            item.id.as_deref() == Some("resume") || any_word(&label, &["resume", "résumé", "cv"]);
        return if !resume {
            yours(Source::You)
        } else if !context.has_resume {
            Decision::Leave {
                source: Source::Resume,
                why: Why::NoResume,
            }
        } else if !item.accepts_pdf {
            Decision::Leave {
                source: Source::Resume,
                why: Why::FileType,
            }
        } else {
            Decision::Place {
                source: Source::Resume,
                value: Value::Resume,
            }
        };
    }
    // A contact box that the contact rules did not fill stays with the profile.
    if matches!(
        item.id.as_deref(),
        Some("first_name" | "last_name" | "email" | "phone")
    ) {
        return Decision::Leave {
            source: Source::Profile,
            why: Why::NoAnswer,
        };
    }
    if item.kind == Kind::LongText && label.contains("cover letter") {
        return Decision::Letter;
    }
    if is_consent(item, &label) {
        return yours(Source::You);
    }
    if is_how_heard(&label) {
        return match careers_option(&item.options, context.company) {
            Some(option) => Decision::Place {
                source: Source::Rule,
                value: Value::Choose(vec![option]),
            },
            None => yours(Source::You),
        };
    }
    if is_yes_request(&label) {
        // A request to join a talent community is answered only when it names this company and is a subscription.
        return match yes_to_join(&label, context.company) {
            Some(rest) if is_marketing(&rest) => marketing_no(item),
            _ => yours(Source::You),
        };
    }
    if is_marketing(&label) {
        return marketing_no(item);
    }
    if let Some(question) = voluntary(&label) {
        return match question {
            Some(question) => saved(item, context, question, Some("US"), &[]),
            None => yours(Source::SavedAnswer),
        };
    }
    match authority(&label) {
        Some(Authority::Unclear) => return yours(Source::SavedAnswer),
        Some(found) => {
            let country = country_named(&item.label).or_else(|| job_country_of(&label, context));
            let Some(country) = country else {
                return yours(Source::SavedAnswer);
            };
            let question = match found {
                Authority::Sponsorship(question) => question,
                Authority::Authorized | Authority::Unclear => "work_authorized",
            };
            return saved(item, context, question, Some(country), &[]);
        }
        None => {}
    }
    if is_postal_label(&label) {
        return postal_code(item, context.details);
    }
    if is_location(item, &label) {
        return location(item, context.details);
    }
    if label == "address line 2" {
        return Decision::Leave {
            source: Source::You,
            why: Why::OnlyYou,
        };
    }
    if is_address_label(&label) {
        let whole = !is_street_only_label(&label) && !city_field;
        return street_text(item, context.details, whole);
    }
    if is_school(&label) {
        return school(item, context.details);
    }
    if label == "country" && !item.options.is_empty() {
        return country_menu(item, context.details);
    }
    if item.control == Control::Combobox && item.options.is_empty() {
        return yours(Source::You);
    }
    Decision::Ask
}

/// The answer to a request to send marketing: the option that means no, when exactly one does.
fn marketing_no(item: &Item) -> Decision {
    let mut no = item
        .options
        .iter()
        .filter(|option| code_meaning("relocate", option) == Some("no"));
    match (no.next(), no.next()) {
        (Some(option), None) => Decision::Place {
            source: Source::Rule,
            value: Value::Choose(vec![option.clone()]),
        },
        _ => Decision::Leave {
            source: Source::You,
            why: Why::OnlyYou,
        },
    }
}

/// Whether a label asks "Select 'Yes' to join ...", with straight or curly quotes.
fn is_yes_request(label: &str) -> bool {
    let text = label
        .replace(['\u{2018}', '\u{2019}'], "'")
        .replace(['\u{201c}', '\u{201d}'], "\"");
    [
        "select 'yes' to join ",
        "select \"yes\" to join ",
        "select yes to join ",
    ]
    .iter()
    .any(|lead| text.starts_with(lead))
}

/// What the Reviewer said a field asks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Profile,
    SavedAnswer,
    Write,
    You,
}

/// The Reviewer's reading of one field. It names no value, address or action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reading {
    pub key: String,
    pub asked: Asked,
    pub question: Option<String>,
    pub country: Option<String>,
    pub meanings: Vec<(usize, String)>,
}

/// What code does with a field the Reviewer read. A country a question needs must be named in the label.
pub fn after_reading(item: &Item, context: &Context<'_>, reading: Option<&Reading>) -> Decision {
    let yours = |source| Decision::Leave {
        source,
        why: Why::OnlyYou,
    };
    let Some(reading) = reading else {
        return yours(Source::You);
    };
    match reading.asked {
        Asked::You => yours(Source::You),
        Asked::Profile | Asked::Write => Decision::Write {
            source: if reading.asked == Asked::Profile {
                Source::Profile
            } else {
                Source::Write
            },
        },
        Asked::SavedAnswer => {
            let Some(question) = reading
                .question
                .as_deref()
                .filter(|question| ASKABLE.contains(question))
                .and_then(question_of)
            else {
                return yours(Source::SavedAnswer);
            };
            let country = match question.scope {
                Scope::Anywhere => None,
                // Voluntary categories are read by code only, and are for the United States.
                Scope::UnitedStates => return yours(Source::SavedAnswer),
                Scope::EachCountry => match country_named(&item.label) {
                    Some(country) if reading.country.as_deref() == Some(country) => Some(country),
                    _ => return yours(Source::SavedAnswer),
                },
            };
            saved(item, context, question.id, country, &reading.meanings)
        }
    }
}

/// The Writer's answer to one field: options by index from 0, or a text, with the profile phrases behind it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Written {
    pub key: String,
    pub options: Vec<usize>,
    pub text: Option<String>,
    pub evidence: Vec<String>,
}

/// The most characters a text for this field may have.
pub fn text_limit(item: &Item) -> usize {
    item.max_length
        .map_or(MAX_ANSWER_CHARS, |max| max.min(MAX_ANSWER_CHARS))
}

/// The checks code makes on a Writer's answer before anything is typed. A text is never cut. Missing evidence never
/// means "no": an answer with none is refused.
pub fn check_written(
    item: &Item,
    written: &Written,
    profile: &[&str],
    company: Option<&str>,
) -> Result<Value, Vec<String>> {
    let refused = |reason: &str| Err(vec![reason.to_string()]);
    if written.evidence.is_empty() {
        return refused("No phrase of your profile supports it.");
    }
    if item.options.is_empty() {
        let Some(text) = written
            .text
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
        else {
            return refused("No text was written.");
        };
        if !matches!(item.control, Control::Input | Control::Textarea) {
            return refused("This field takes no text.");
        }
        let limit = text_limit(item);
        if text.chars().count() > limit {
            return Err(vec![format!("The text is longer than {limit} characters.")]);
        }
        let sentence = Sentence {
            text: text.to_string(),
            evidence: written.evidence.clone(),
            starts_paragraph: true,
        };
        let findings = code_findings(&[sentence], profile, &item.label, company);
        if !findings.is_empty() {
            return Err(findings);
        }
        // A single-line box gets one line.
        let text = if item.control == Control::Input {
            text.split_whitespace().collect::<Vec<_>>().join(" ")
        } else {
            text.to_string()
        };
        return Ok(Value::Text {
            text,
            compare: Compare::Exact,
        });
    }
    let profile: Vec<String> = profile.iter().map(|text| plain(text)).collect();
    let stands_in_profile = |phrase: &String| {
        let sought = plain(phrase);
        !sought.is_empty() && profile.iter().any(|text| stands(&sought, text))
    };
    if !written.evidence.iter().all(stands_in_profile) {
        return refused("Its evidence is not word for word in your profile.");
    }
    if written.options.is_empty() || (written.options.len() > 1 && !item.multiple) {
        return refused("It does not name one option of the menu.");
    }
    let chosen: Option<Vec<String>> = written
        .options
        .iter()
        .map(|index| item.options.get(*index).cloned())
        .collect();
    match chosen {
        Some(options) => Ok(Value::Choose(options)),
        None => refused("It names an option that is not in the menu."),
    }
}
