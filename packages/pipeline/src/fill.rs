//! The rules of filling an employer's form (docs/adr/0062-live-filling.md): whether a job can be filled, the form's
//! address, and which value goes in which box. Code alone decides; a field with no rule gets no value.

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use crate::claim::ApplyQueue;
use crate::profile::Details;

/// How many forms may be open at once.
pub const MAX_OPEN_FILLS: usize = 5;

/// How many jobs may wait for their turn.
pub const MAX_WAITING_FILLS: usize = 100;

/// The one platform this build fills.
const GREENHOUSE: &str = "greenhouse";

/// The host the form is opened on, and the only one a stored job can send the browser to.
pub const FORM_HOST: &str = "job-boards.greenhouse.io";

/// Whether a job can be filled, and if not, the first reason why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Offer {
    NotSetUp,
    NotYours,
    NotSupported,
    NotApplied,
    /// You took the form over, and have not said whether you submitted it.
    AnswerFirst,
    NotListed,
    NoProfile,
    Full,
    CanStart,
}

impl Offer {
    /// The word the dashboard API uses.
    pub fn as_str(self) -> &'static str {
        match self {
            Offer::NotSetUp => "not_set_up",
            Offer::NotYours => "not_yours",
            Offer::NotSupported => "not_supported",
            Offer::NotApplied => "not_applied",
            Offer::AnswerFirst => "answer_first",
            Offer::NotListed => "not_listed",
            Offer::NoProfile => "no_profile",
            Offer::Full => "full",
            Offer::CanStart => "can_start",
        }
    }
}

/// What the offer is decided from.
#[derive(Debug, Clone, Copy)]
pub struct Facts<'a> {
    /// The server has a worker, and both of the worker's walls are up.
    pub set_up: bool,
    pub first_account: bool,
    pub platform: &'a str,
    pub requisition_id: Option<&'a str>,
    pub queue: ApplyQueue,
    /// Whether you took it over and may have submitted it.
    pub taken_over: bool,
    /// `platform/board` of the company list that last listed the posting.
    pub board: Option<&'a str>,
    pub has_profile: bool,
    /// How many jobs already wait for their turn.
    pub waiting: usize,
}

/// The first reason that stops a fill, in the order the facts are listed in the spec, or `CanStart`.
pub fn offer(facts: &Facts<'_>) -> Offer {
    if !facts.set_up {
        Offer::NotSetUp
    } else if !facts.first_account {
        Offer::NotYours
    } else if facts.platform != GREENHOUSE || !facts.requisition_id.is_some_and(is_number) {
        Offer::NotSupported
    } else if facts.queue != ApplyQueue::Started {
        Offer::NotApplied
    } else if facts.taken_over {
        Offer::AnswerFirst
    } else if facts.board.is_none_or(|board| board_name(board).is_none()) {
        Offer::NotListed
    } else if !facts.has_profile {
        Offer::NoProfile
    } else if facts.waiting >= MAX_WAITING_FILLS {
        Offer::Full
    } else {
        Offer::CanStart
    }
}

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

/// The board's own name, from `greenhouse/name`.
fn board_name(board: &str) -> Option<&str> {
    board
        .strip_prefix(GREENHOUSE)?
        .strip_prefix('/')
        .filter(|name| !name.is_empty())
}

/// The address of the bare form, built from the board and the requisition ID. The stored link is never used.
pub fn form_address(board: &str, requisition_id: &str) -> Option<String> {
    let name = board_name(board)?;
    is_number(requisition_id).then(|| {
        format!(
            "https://{FORM_HOST}/embed/job_app?for={}&token={requisition_id}",
            percent_encoded(name)
        )
    })
}

fn percent_encoded(text: &str) -> String {
    let mut encoded = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// What kind of control the form has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Text,
    Email,
    Tel,
    Url,
    LongText,
    Choice,
    File,
    Other,
}

impl Kind {
    /// True for the single-line boxes a value may be typed into.
    fn typeable(self) -> bool {
        matches!(self, Kind::Text | Kind::Email | Kind::Tel | Kind::Url)
    }
}

/// One control of the form, as the worker read it. It never holds what is in the box.
#[derive(Debug, Clone, Copy)]
pub struct FormField<'a> {
    pub key: &'a str,
    pub id: Option<&'a str>,
    pub label: &'a str,
    pub kind: Kind,
}

/// How the box is read back and compared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Compare {
    Exact,
    /// A phone number, which the page may format.
    Digits,
}

/// Why a box is left for the person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Note {
    Choice,
    File,
    Question,
    NotInProfile,
    NameUnclear,
    HasOtherText,
    /// A search gave no result that is the city, region and country, though the city alone was searched and the region
    /// too.
    NoMatch,
    /// A search gave more than one result that is the city, region and country.
    SeveralMatches,
    /// A search gave no result within the time the worker waits.
    NoResultInTime,
    /// The school's list has no single option with the school's name.
    School,
    /// The school's search gave more than one option with the school's name.
    SchoolSeveral,
    /// A follow-up box whose condition does not hold: the earlier answer means it does not apply.
    NotNeeded,
}

impl Note {
    pub fn as_str(self) -> &'static str {
        match self {
            Note::Choice => "choice",
            Note::File => "file",
            Note::Question => "question",
            Note::NotInProfile => "not_in_profile",
            Note::NameUnclear => "name_unclear",
            Note::HasOtherText => "has_other_text",
            Note::NoMatch => "no_match",
            Note::SeveralMatches => "several_matches",
            Note::NoResultInTime => "no_result_in_time",
            Note::School => "school",
            Note::SchoolSeveral => "school_several",
            Note::NotNeeded => "not_needed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedValue {
    pub key: String,
    pub value: String,
    pub compare: Compare,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeftField {
    pub key: String,
    pub note: Note,
}

/// Every field of the form is in exactly one of the two lists, in page order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Plan {
    pub values: Vec<PlannedValue>,
    pub left: Vec<LeftField>,
}

/// The rows of the fill table.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Row {
    FirstName,
    LastName,
    Email,
    Phone,
    LinkedIn,
    GitHub,
    Website,
}

/// A label in lower case, without outer spaces, a trailing `*` and repeated spaces.
fn normal_label(label: &str) -> String {
    let lower = label.to_lowercase();
    let trimmed = lower.trim().trim_end_matches('*');
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    words.join(" ")
}

fn row_of(field: &FormField<'_>) -> Option<Row> {
    let by_id = match field.id {
        Some("first_name") => Some(Row::FirstName),
        Some("last_name") => Some(Row::LastName),
        Some("email") => Some(Row::Email),
        Some("phone") => Some(Row::Phone),
        _ => None,
    };
    by_id.or_else(|| match normal_label(field.label).as_str() {
        "linkedin" | "linkedin profile" | "linkedin url" | "linkedin profile url" => {
            Some(Row::LinkedIn)
        }
        "github" | "github profile" | "github url" | "github profile url" => Some(Row::GitHub),
        "website" | "personal website" | "website url" => Some(Row::Website),
        _ => None,
    })
}

/// The first and last name, only when the name is exactly two words: otherwise nothing says where the first ends.
fn name_part(name: Option<&str>, row: Row) -> Result<&str, Note> {
    let name = name.ok_or(Note::NotInProfile)?;
    let mut words = name.split_whitespace();
    match (words.next(), words.next(), words.next()) {
        (Some(first), Some(last), None) => Ok(if row == Row::FirstName { first } else { last }),
        (None, _, _) => Err(Note::NotInProfile),
        _ => Err(Note::NameUnclear),
    }
}

fn value_of(row: Row, details: &Details) -> Result<String, Note> {
    let saved = |value: &Option<String>| {
        value
            .as_deref()
            .filter(|text| !text.trim().is_empty())
            .map(ToString::to_string)
            .ok_or(Note::NotInProfile)
    };
    match row {
        Row::FirstName | Row::LastName => {
            name_part(details.name.as_deref(), row).map(ToString::to_string)
        }
        Row::Email => saved(&details.email),
        Row::Phone => saved(&details.phone),
        Row::LinkedIn => saved(&details.linkedin),
        Row::GitHub => saved(&details.github),
        Row::Website => saved(&details.website),
    }
}

/// Which value goes in which box. A box that no row names, that two fields claim, or that is not a single-line box gets
/// no value and says why.
pub fn plan(fields: &[FormField<'_>], details: &Details) -> Plan {
    let rows: Vec<Option<Row>> = fields
        .iter()
        .map(|field| row_of(field).filter(|_| field.kind.typeable()))
        .collect();
    let mut plan = Plan::default();
    for (field, row) in fields.iter().zip(&rows) {
        let claimed_once = |row: Row| rows.iter().filter(|other| **other == Some(row)).count() == 1;
        let found = match row {
            Some(row) if claimed_once(*row) => value_of(*row, details).map(|value| (*row, value)),
            _ => Err(match field.kind {
                Kind::Choice => Note::Choice,
                Kind::File => Note::File,
                _ => Note::Question,
            }),
        };
        match found {
            Ok((row, value)) => plan.values.push(PlannedValue {
                key: field.key.to_string(),
                value,
                compare: if row == Row::Phone {
                    Compare::Digits
                } else {
                    Compare::Exact
                },
            }),
            Err(note) => plan.left.push(LeftField {
                key: field.key.to_string(),
                note,
            }),
        }
    }
    plan
}
