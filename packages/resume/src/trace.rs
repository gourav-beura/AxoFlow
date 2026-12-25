//! What a reading records about itself (docs/adr/0055-langfuse-traces.md). The PDF is never part of it: only its size.
//! The answer is recorded from what the app keeps of it (`read_details`), with the contact details replaced, because
//! only this crate knows the reply's shape. A text that may still hold a passport, ID or Social Security number is left
//! out whole. Removing too much is accepted; leaving a contact value or such a number in is not.

use anthropic::types::beta::messages::{BetaContentBlock, BetaIterationsUsageItem, BetaMessage};
use axoflow_pipeline::model_call::{Attempt, CANCELLED, ModelCall, Outcome, Tokens};
use axoflow_pipeline::profile::{Details, read_details};
use serde_json::Value;

use crate::request::{INSTRUCTION, INSTRUCTION_VERSION, MODEL};

const TASK: &str = "read-resume";
const REMOVED: &str = "[removed]";

/// The top-level fields of the details that are contact details or links. The address is replaced part by part, and
/// each project's link too.
const CONTACT_FIELDS: [&str; 6] = ["name", "email", "phone", "linkedin", "github", "website"];

/// The record of a reading of a PDF of this size, before anything is known about it. It stands for a reading that was
/// left before it ended.
pub fn started_call(pdf_bytes: usize) -> ModelCall {
    ModelCall {
        task: TASK,
        asked_model: MODEL.to_string(),
        served_model: None,
        attempts: Vec::new(),
        input: format!("{INSTRUCTION}\n\nAttached: a PDF of {pdf_bytes} bytes."),
        output: None,
        outcome: Outcome::Error(CANCELLED),
        request_id: None,
        instruction_version: Some(INSTRUCTION_VERSION),
        tags: &["profile"],
    }
}

/// Adds what the reply says about the call: the request ID, the model that served it and the tokens.
pub(crate) fn note_reply(call: &mut ModelCall, message: &BetaMessage) {
    call.request_id = message.request_id().map(str::to_string);
    call.served_model = Some(message.model.as_str().to_string());
    call.attempts = attempts(message);
}

/// The attempts the API reports, or, when it lists none, the reply's own usage under the model that served it.
fn attempts(message: &BetaMessage) -> Vec<Attempt> {
    let usage = &message.usage;
    let listed = usage.iterations.as_deref().unwrap_or_default();
    if listed.is_empty() {
        return vec![Attempt {
            model: message.model.as_str().to_string(),
            tokens: Tokens::from_reported(
                usage.input_tokens,
                usage.output_tokens,
                usage.cache_read_input_tokens.unwrap_or(0),
                usage.cache_creation_input_tokens.unwrap_or(0),
            ),
        }];
    }
    listed
        .iter()
        .map(|item| Attempt {
            model: item
                .model()
                .map_or_else(|| MODEL.to_string(), |model| model.as_str().to_string()),
            // A kind of entry this build does not know may be billed in another way.
            tokens: match item {
                BetaIterationsUsageItem::Unknown(_) => None,
                _ => reported(item),
            },
        })
        .collect()
}

fn reported(item: &BetaIterationsUsageItem) -> Option<Tokens> {
    Tokens::from_reported(
        item.input_tokens()?,
        item.output_tokens()?,
        item.cache_read_input_tokens()?,
        item.cache_creation_input_tokens()?,
    )
}

/// What is recorded in place of the text of a reply that was not read: its length only.
pub(crate) fn length_only(message: &BetaMessage) -> String {
    let characters: usize = message
        .content
        .iter()
        .map(|block| match block {
            BetaContentBlock::Text(text) => text.text.chars().count(),
            _ => 0,
        })
        .sum();
    format!("[not recorded: {characters} characters]")
}

/// What the app keeps of the reported details, as JSON with every contact value replaced, its repeats in other texts
/// included. A number the app removes, such as an ID number, is therefore not in it.
pub(crate) fn redacted(reported: &Details) -> Option<String> {
    let kept = read_details(reported.clone()).details;
    let mut value = serde_json::to_value(&kept).ok()?;
    // Both, because the app drops or shortens a contact value that the other texts may still repeat in full.
    let secrets = Secrets::of([reported, &kept]);
    let object = value.as_object_mut()?;
    for (key, field) in object.iter_mut() {
        match key.as_str() {
            "address" => {
                if let Some(parts) = field.as_object_mut() {
                    parts.values_mut().for_each(remove);
                }
            }
            "projects" => {
                for project in field.as_array_mut().into_iter().flatten() {
                    for (key, field) in project.as_object_mut().into_iter().flatten() {
                        if key == "link" {
                            remove(field);
                        } else {
                            secrets.scrub_all(field);
                        }
                    }
                }
            }
            key if CONTACT_FIELDS.contains(&key) => remove(field),
            _ => secrets.scrub_all(field),
        }
    }
    serde_json::to_string(&value).ok()
}

/// Replaces a value that is there. A null stays null.
fn remove(field: &mut Value) {
    if !field.is_null() {
        *field = Value::String(REMOVED.to_string());
    }
}

/// A reported contact value, in lower case. A `whole` one is only replaced where it stands on its own, so that a short
/// one does not eat into other words.
struct Secret {
    text: Vec<char>,
    whole: bool,
}

struct Secrets {
    /// The longest first.
    values: Vec<Secret>,
    /// The digits of each reported phone number that has enough to tell it from a date.
    phones: Vec<String>,
}

/// A character of a script that writes no space between words, so that a letter beside it says nothing about where a
/// word ends: Thai, kana, the CJK ideographs and Hangul.
fn unspaced(character: char) -> bool {
    matches!(
        character,
        '\u{0e00}'..='\u{0e7f}'
            | '\u{3040}'..='\u{30ff}'
            | '\u{3400}'..='\u{4dbf}'
            | '\u{4e00}'..='\u{9fff}'
            | '\u{ac00}'..='\u{d7af}'
            | '\u{f900}'..='\u{faff}'
            | '\u{20000}'..='\u{3ffff}'
    )
}

/// One character in lower case, so that a position in the lowered text is the same position in the text.
fn lower(character: char) -> char {
    character.to_lowercase().next().unwrap_or(character)
}

impl Secrets {
    fn of(all: [&Details; 2]) -> Secrets {
        let mut values = Vec::new();
        let mut add = |value: &str, whole: bool| {
            let text: Vec<char> = value.trim().chars().map(lower).collect();
            // A blank or one-character value would turn every such letter of a text into the mark.
            if text.len() >= 2 {
                let whole = whole || text.len() < 4;
                values.push(Secret { text, whole });
            }
        };
        let mut phones = Vec::new();
        for details in all {
            let address = &details.address;
            for value in [
                &details.name,
                &details.email,
                &details.phone,
                &address.street,
                &address.city,
                &address.region,
                &address.postal_code,
                &address.country,
            ]
            .into_iter()
            .flatten()
            {
                add(value, false);
            }
            if let Some(name) = &details.name {
                let words = name.split(|c: char| c.is_whitespace() || c == ',' || c == '.');
                // Also each part between any other marks: a nickname in brackets or quotes, and each half of a
                // hyphenated name. The words above stay, for a name whose accents are marks of their own.
                let parts = name.split(|c: char| !c.is_alphanumeric());
                for word in words.chain(parts.clone()) {
                    add(word, true);
                }
                // A name in an unspaced script is often written without the space it was reported with.
                if name.chars().any(unspaced) {
                    add(&name.split_whitespace().collect::<String>(), false);
                    add(
                        &parts
                            .filter(|part| part.chars().any(unspaced))
                            .collect::<String>(),
                        false,
                    );
                }
            }
            let links = [&details.linkedin, &details.github, &details.website]
                .into_iter()
                .chain(details.projects.iter().map(|project| &project.link))
                .flatten();
            for link in links {
                add(link, false);
                // The same link is often written without its scheme or `www.`.
                let bare = link.trim();
                let bare = bare.split_once("://").map_or(bare, |(_, rest)| rest);
                let bare = bare.strip_prefix("www.").unwrap_or(bare);
                add(bare.trim_end_matches('/'), false);
            }
            phones.extend(
                details
                    .phone
                    .as_deref()
                    .map(digits)
                    .filter(|digits| digits.len() >= 7),
            );
        }
        values.sort_by_key(|secret| std::cmp::Reverse(secret.text.len()));
        Secrets { values, phones }
    }

    fn scrub_all(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.scrub(text),
            Value::Array(list) => list.iter_mut().for_each(|item| self.scrub_all(item)),
            Value::Object(map) => map.values_mut().for_each(|item| self.scrub_all(item)),
            _ => {}
        }
    }

    /// Removes the reported values, then anything that looks like a phone number, an address or a link. What is left
    /// is kept only when it can hold no ID number.
    fn scrub(&self, text: &str) -> String {
        let cleaned = links(&self.phones(&self.repeats(text)));
        if may_hold_id_number(&cleaned) {
            REMOVED.to_string()
        } else {
            cleaned
        }
    }

    fn repeats(&self, text: &str) -> String {
        let original: Vec<char> = text.chars().collect();
        let lowered: Vec<char> = original.iter().copied().map(lower).collect();
        let part_of_word = |index: usize| {
            lowered
                .get(index)
                .is_some_and(|next| next.is_alphanumeric() && !unspaced(*next))
        };
        let mut out = String::new();
        let mut at = 0;
        while let Some(character) = original.get(at) {
            let found = self.values.iter().find(|secret| {
                let end = at + secret.text.len();
                lowered.get(at..end) == Some(secret.text.as_slice())
                    && !(secret.whole
                        && (at.checked_sub(1).is_some_and(part_of_word) || part_of_word(end)))
            });
            match found {
                Some(secret) => {
                    out.push_str(REMOVED);
                    at += secret.text.len();
                }
                None => {
                    out.push(*character);
                    at += 1;
                }
            }
        }
        out
    }

    /// Replaces each run of digits and the marks phone numbers are written with, when it has 10 digits or more, holds
    /// the reported number, or is that number without its country code.
    fn phones(&self, text: &str) -> String {
        let mut out = String::new();
        let mut run = String::new();
        for character in text.chars() {
            if in_phone(character) {
                run.push(character);
            } else {
                self.end_run(&mut out, &mut run);
                out.push(character);
            }
        }
        self.end_run(&mut out, &mut run);
        out
    }

    fn end_run(&self, out: &mut String, run: &mut String) {
        let found = digits(run);
        // A trunk prefix, the zero in front of a local number, is not part of the number with its country code.
        let local = found.trim_start_matches('0');
        let phone = found.chars().count() >= 10
            || self
                .phones
                .iter()
                .any(|phone| found.contains(phone) || (local.len() >= 7 && phone.ends_with(local)));
        if phone {
            // The white space around the number stays.
            let start = run.len() - run.trim_start().len();
            let end = run.trim_end().len();
            out.push_str(run.get(..start).unwrap_or_default());
            out.push_str(REMOVED);
            out.push_str(run.get(end..).unwrap_or_default());
        } else {
            out.push_str(run);
        }
        run.clear();
    }
}

fn digits(text: &str) -> String {
    text.chars()
        .filter(|character| character.is_numeric())
        .collect()
}

fn in_phone(character: char) -> bool {
    character.is_numeric()
        || character.is_whitespace()
        || matches!(
            character,
            '-' | '.' | '(' | ')' | '+' | '/' | '\u{2010}'..='\u{2015}' | '\u{2212}'
        )
}

/// How many digits in a row are too many to keep: a passport number has six or more, a Social Security number nine.
const ID_DIGITS: usize = 6;

/// Whether the text may hold a passport, ID or Social Security number, labelled or not. It does not say which part is
/// the number, so the whole text is left out. Digits count together until a word stands between them. A year counts
/// like any other digits, unless all of what was counted together is a date (`is_date`).
fn may_hold_id_number(text: &str) -> bool {
    // What is being counted: where it starts and ends, its digits, and the word in front of it.
    let (mut start, mut end, mut run) = (None, 0, 0);
    let mut before = "";
    let too_long = |start: Option<usize>, end: usize, run: usize, before: &str| {
        run >= ID_DIGITS
            && !start
                .and_then(|start| text.get(start..end))
                .is_some_and(|stretch| is_date(stretch, before))
    };
    for word in text
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
    {
        let count = word.chars().filter(|c| c.is_numeric()).count();
        let length = word.chars().count();
        // A short word in capitals is a part of some ID numbers, as in `QQ 12 34 56 C`.
        let part = length <= 2 && word.chars().all(char::is_uppercase);
        if count == 0 && !part {
            if too_long(start, end, run, before) {
                return true;
            }
            (start, run, before) = (None, 0, word);
            continue;
        }
        // Some national ID numbers mix letters with fewer digits.
        if count > 0 && count < length && count >= 4 && length >= 8 {
            return true;
        }
        // The word is a slice of the text, so this is its position in it.
        let at = word.as_ptr().addr() - text.as_ptr().addr();
        start.get_or_insert(at);
        end = at + word.len();
        run += count;
    }
    too_long(start, end, run, before)
}

/// Whether the whole of a stretch of digits is one of the few dates that are long enough to look like an ID number: a
/// range of two years such as `2019 - 2023`, a month and year such as `01/2019`, or the number and year of a standard
/// after `ISO` or `IEC`, such as `27001:2013`. Any digit or capital part beside it makes it none of these.
fn is_date(stretch: &str, before: &str) -> bool {
    let digits = |text: &str| text.bytes().all(|byte| byte.is_ascii_digit());
    let year = |text: &str| {
        text.len() == 4 && digits(text) && (text.starts_with("19") || text.starts_with("20"))
    };
    if let Some((month, of)) = stretch.split_once('/') {
        return month.len() == 2 && digits(month) && ("01"..="12").contains(&month) && year(of);
    }
    if let Some((number, of)) = stretch.split_once(':') {
        return matches!(before, "ISO" | "IEC")
            && matches!(number.len(), 4 | 5)
            && digits(number)
            && year(of);
    }
    stretch
        .split_once(['-', '\u{2013}', '\u{2014}'])
        .is_some_and(|(from, to)| {
            let (from, to) = (from.trim(), to.trim());
            year(from) && year(to) && from <= to
        })
}

/// Replaces each word that holds `@`, `://` or `www.`, or is a domain name with a path.
fn links(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(|piece| {
            let word = piece.trim_end();
            if is_link(word) {
                format!("{REMOVED}{}", piece.get(word.len()..).unwrap_or_default())
            } else {
                piece.to_string()
            }
        })
        .collect()
}

fn is_link(word: &str) -> bool {
    const ENDINGS: [&str; 10] = [
        ".com", ".net", ".org", ".io", ".dev", ".me", ".app", ".co", ".ai", ".in",
    ];
    let word = word.to_lowercase();
    word.contains('@')
        || word.contains('\u{ff20}')
        || word.contains("://")
        || word.contains("www.")
        || word
            .split_once('/')
            .is_some_and(|(host, _)| ENDINGS.iter().any(|ending| host.ends_with(ending)))
}
