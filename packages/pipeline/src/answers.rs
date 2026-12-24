//! The answers to the questions application forms ask that a résumé does not state, and their rules
//! (docs/adr/0046-application-answers.md). The list of questions is fixed. Each one can be answered, declined or left
//! alone, and leaving it alone is no entry at all. The contract has the same questions, options, countries and limits,
//! and a backend test compares the two.
//!
//! An answer is always a list of texts, so one shape covers every kind. No message here holds a value that was sent.

use alloc::collections::BTreeSet;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde::{Deserialize, Serialize};

use crate::profile::{clean, has_id_number};

// The limits on text are in Unicode characters.
pub const MAX_TEXT: usize = 200;
pub const MAX_ITEM: usize = 100;
pub const MAX_ITEMS: usize = 50;
pub const MAX_COUNTRIES: usize = 20;
/// The most changes one save may hold.
pub const MAX_CHANGES: usize = 200;

/// What a reply to a question holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Exactly one of the options.
    One(&'static [&'static str]),
    /// One or more of the options.
    Many(&'static [&'static str]),
    /// One text.
    Text,
    /// A list of texts.
    List,
}

/// Which country an answer belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// The question has no country.
    Anywhere,
    /// The answer is for one country, any of `COUNTRIES`.
    EachCountry,
    /// The categories belong to the United States, so an answer never stands for another country.
    UnitedStates,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Question {
    pub id: &'static str,
    pub kind: Kind,
    pub scope: Scope,
}

const fn question(id: &'static str, kind: Kind, scope: Scope) -> Question {
    Question { id, kind, scope }
}

const YES_NO: &[&str] = &["yes", "no"];

/// Every question, in the order the answers are listed.
pub static QUESTIONS: [Question; 19] = {
    use Kind::{List, Many, One, Text};
    use Scope::{Anywhere, EachCountry, UnitedStates};
    [
        question("work_authorized", One(YES_NO), EachCountry),
        question(
            "work_permit",
            One(&[
                "citizen",
                "permanent_resident",
                "refugee_or_asylee",
                "work_visa",
                "student_visa",
                "other",
            ]),
            EachCountry,
        ),
        question("sponsorship_now", One(YES_NO), EachCountry),
        question("sponsorship_future", One(YES_NO), EachCountry),
        question("pay_expectation", Text, EachCountry),
        question(
            "work_arrangement",
            Many(&["on_site", "hybrid", "remote"]),
            Anywhere,
        ),
        question(
            "employment_type",
            Many(&["full_time", "part_time", "contract", "internship"]),
            Anywhere,
        ),
        question("relocate", One(YES_NO), Anywhere),
        question("start_availability", Text, Anywhere),
        question("target_titles", List, Anywhere),
        question("target_locations", List, Anywhere),
        question("excluded_title_words", List, Anywhere),
        question("excluded_locations", List, Anywhere),
        question("excluded_companies", List, Anywhere),
        question(
            "gender",
            One(&["female", "male", "non_binary"]),
            UnitedStates,
        ),
        question("hispanic_or_latino", One(YES_NO), UnitedStates),
        question(
            "race",
            One(&[
                "american_indian_or_alaska_native",
                "asian",
                "black_or_african_american",
                "native_hawaiian_or_other_pacific_islander",
                "white",
                "two_or_more",
            ]),
            UnitedStates,
        ),
        question("veteran_status", One(YES_NO), UnitedStates),
        question("disability", One(YES_NO), UnitedStates),
    ]
};

/// The ISO 3166-1 alpha-2 codes, in order.
#[rustfmt::skip]
pub static COUNTRIES: [&str; 249] = [
    "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ", "BA", "BB",
    "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS", "BT", "BV", "BW", "BY",
    "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN", "CO", "CR", "CU", "CV", "CW", "CX",
    "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE", "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK",
    "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF", "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS",
    "GT", "GU", "GW", "GY", "HK", "HM", "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR",
    "IS", "IT", "JE", "JM", "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA",
    "LB", "LC", "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK",
    "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA", "NC", "NE",
    "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG", "PH", "PK", "PL", "PM",
    "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW", "SA", "SB", "SC", "SD", "SE", "SG",
    "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS", "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF",
    "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO", "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY",
    "UZ", "VA", "VC", "VE", "VG", "VI", "VN", "VU", "WF", "WS", "YE", "YT", "ZA", "ZM", "ZW",
];

/// A reply: an answer with its values, or a refusal to say. No reply at all is no entry.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase", deny_unknown_fields)]
pub enum Reply {
    Answered { values: Vec<String> },
    // Braces, so that a `values` beside `declined` is refused and not ignored.
    Declined {},
}

/// One change of a save: the reply the page loaded and the new one. None is no entry.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    pub question: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub country: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub from: Option<Reply>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub to: Option<Reply>,
}

/// A question and the country its answer is for, both known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Key {
    pub question: &'static Question,
    pub country: Option<&'static str>,
}

impl Key {
    /// Its place in the list: the order of the questions, then the country code.
    pub fn order(&self) -> (usize, Option<&'static str>) {
        let index = QUESTIONS
            .iter()
            .position(|listed| listed.id == self.question.id);
        (index.unwrap_or(QUESTIONS.len()), self.country)
    }

    fn refuse(&self, problem: Problem) -> Refused {
        Refused {
            question: Some(self.question.id),
            country: self.country,
            problem,
        }
    }
}

/// A change whose question, country and new reply the rules accept. `from` is kept as it was sent: it is only compared.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedChange {
    pub key: Key,
    pub from: Option<Reply>,
    pub to: Option<Reply>,
}

/// Why a reply cannot be saved. It names the question and the country only when both are known ones.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub question: Option<&'static str>,
    pub country: Option<&'static str>,
    pub problem: Problem,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    UnknownQuestion,
    UnknownCountry,
    NeedsCountry,
    NoCountry,
    UnitedStatesOnly,
    Empty,
    OneOnly,
    UnknownOption,
    TooLong(usize),
    TooMany(usize),
    IdNumber,
    TooManyCountries,
    Repeated,
    ChangeCount,
}

impl core::fmt::Display for Refused {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match (self.problem, self.question) {
            (Problem::ChangeCount, _) => f.write_str("changes")?,
            (_, None) => f.write_str("question")?,
            (_, Some(question)) => f.write_str(question)?,
        }
        if let Some(country) = self.country {
            write!(f, ".{country}")?;
        }
        f.write_str(": ")?;
        match self.problem {
            Problem::UnknownQuestion => f.write_str("There is no such question."),
            Problem::UnknownCountry => f.write_str("There is no such country."),
            Problem::NeedsCountry => f.write_str("Name a country."),
            Problem::NoCountry => f.write_str("This question has no country."),
            Problem::UnitedStatesOnly => {
                f.write_str("This question is for the United States only.")
            }
            Problem::Empty => f.write_str("Give an answer, or leave the question out."),
            Problem::OneOnly => f.write_str("Give one answer."),
            Problem::UnknownOption => f.write_str("Choose one of the options."),
            Problem::TooLong(max) => write!(f, "Use at most {max} characters."),
            Problem::TooMany(max) => write!(f, "Use at most {max} items."),
            Problem::IdNumber => {
                f.write_str("Remove the ID or passport number. AxoFlow does not keep them.")
            }
            Problem::TooManyCountries => write!(f, "Use at most {MAX_COUNTRIES} countries."),
            Problem::Repeated => f.write_str("Name each question and country once."),
            Problem::ChangeCount => write!(f, "Send 1 to {MAX_CHANGES} changes."),
        }
    }
}

impl core::error::Error for Refused {}

/// The question and country, when the list has the question and the country fits it.
pub fn check_key(question: &str, country: Option<&str>) -> Result<Key, Refused> {
    let unnamed = |problem| Refused {
        question: None,
        country: None,
        problem,
    };
    let question = QUESTIONS
        .iter()
        .find(|listed| listed.id == question)
        .ok_or_else(|| unnamed(Problem::UnknownQuestion))?;
    let without = Key {
        question,
        country: None,
    };
    let country = match country {
        None => None,
        Some(sent) => Some(
            COUNTRIES
                .iter()
                .copied()
                .find(|code| *code == sent)
                .ok_or_else(|| without.refuse(Problem::UnknownCountry))?,
        ),
    };
    let key = Key { question, country };
    match (question.scope, country) {
        (Scope::Anywhere, None) | (Scope::EachCountry, Some(_)) => Ok(key),
        (Scope::UnitedStates, Some("US")) => Ok(key),
        (Scope::Anywhere, Some(_)) => Err(key.refuse(Problem::NoCountry)),
        (Scope::EachCountry, None) => Err(key.refuse(Problem::NeedsCountry)),
        (Scope::UnitedStates, _) => Err(key.refuse(Problem::UnitedStatesOnly)),
    }
}

/// The reply as it is stored: texts cleaned as in the profile, blanks and exact duplicates dropped, and "many" values
/// in the order of the question's options.
pub fn check_reply(key: Key, reply: Reply) -> Result<Reply, Refused> {
    let Reply::Answered { values } = reply else {
        return Ok(Reply::Declined {});
    };
    let mut kept: Vec<String> = Vec::new();
    for value in values {
        let value = clean(&value, false);
        if !value.is_empty() && !kept.contains(&value) {
            kept.push(value);
        }
    }
    if kept.is_empty() {
        return Err(key.refuse(Problem::Empty));
    }
    let values = match key.question.kind {
        Kind::One(options) => {
            if kept.len() > 1 {
                return Err(key.refuse(Problem::OneOnly));
            }
            in_option_order(key, options, &kept)?
        }
        Kind::Many(options) => in_option_order(key, options, &kept)?,
        Kind::Text => {
            if kept.len() > 1 {
                return Err(key.refuse(Problem::OneOnly));
            }
            check_texts(key, &kept, MAX_TEXT)?;
            kept
        }
        Kind::List => {
            check_texts(key, &kept, MAX_ITEM)?;
            if kept.len() > MAX_ITEMS {
                return Err(key.refuse(Problem::TooMany(MAX_ITEMS)));
            }
            kept
        }
    };
    Ok(Reply::Answered { values })
}

fn in_option_order(key: Key, options: &[&str], values: &[String]) -> Result<Vec<String>, Refused> {
    if values
        .iter()
        .any(|value| !options.contains(&value.as_str()))
    {
        return Err(key.refuse(Problem::UnknownOption));
    }
    Ok(options
        .iter()
        .filter(|option| values.iter().any(|value| value == *option))
        .map(|option| option.to_string())
        .collect())
}

fn check_texts(key: Key, values: &[String], max: usize) -> Result<(), Refused> {
    for value in values {
        if has_id_number(value) {
            return Err(key.refuse(Problem::IdNumber));
        }
        if value.chars().count() > max {
            return Err(key.refuse(Problem::TooLong(max)));
        }
    }
    Ok(())
}

/// Every change of a save, checked before any of them is made.
pub fn check_changes(changes: Vec<Change>) -> Result<Vec<CheckedChange>, Refused> {
    if changes.is_empty() || changes.len() > MAX_CHANGES {
        return Err(Refused {
            question: None,
            country: None,
            problem: Problem::ChangeCount,
        });
    }
    let mut checked: Vec<CheckedChange> = Vec::new();
    for change in changes {
        let key = check_key(&change.question, change.country.as_deref())?;
        if checked.iter().any(|earlier| earlier.key == key) {
            return Err(key.refuse(Problem::Repeated));
        }
        let to = change.to.map(|to| check_reply(key, to)).transpose()?;
        checked.push(CheckedChange {
            key,
            from: change.from,
            to,
        });
    }
    Ok(checked)
}

/// Refuses a save that would leave answers for more than `MAX_COUNTRIES` countries. `before` is what was stored and
/// `after` what would be, and the message names the first change that adds a country past the limit.
pub fn check_countries(
    changes: &[CheckedChange],
    before: &[Key],
    after: &[Key],
) -> Result<(), Refused> {
    let countries = |keys: &[Key]| -> BTreeSet<&'static str> {
        keys.iter().filter_map(|key| key.country).collect()
    };
    let after = countries(after);
    if after.len() <= MAX_COUNTRIES {
        return Ok(());
    }
    // The countries that stay, to which each change's is added in the order sent.
    let mut held: BTreeSet<&str> = countries(before).intersection(&after).copied().collect();
    let added = changes.iter().find(|change| {
        change.to.is_some()
            && change
                .key
                .country
                .is_some_and(|country| held.insert(country) && held.len() > MAX_COUNTRIES)
    });
    Err(Refused {
        question: added.map(|change| change.key.question.id),
        country: added.and_then(|change| change.key.country),
        problem: Problem::TooManyCountries,
    })
}
