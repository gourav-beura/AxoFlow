//! What a reading records about itself (docs/adr/0055-langfuse-traces.md). The PDF is never part of it: only its size.
//! The answer is recorded with the contact details replaced, because only this crate knows the reply's shape. Removing
//! too much is accepted; leaving a contact value in is not.

use anthropic::types::beta::messages::{BetaContentBlock, BetaIterationsUsageItem, BetaMessage};
use axoflow_pipeline::model_call::{Attempt, CANCELLED, ModelCall, Outcome, Tokens};
use axoflow_pipeline::profile::Details;
use serde_json::Value;

use crate::request::{INSTRUCTION, MODEL};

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

/// The details as JSON with every contact value replaced, its repeats in other texts included.
pub(crate) fn redacted(details: &Details) -> Option<String> {
    let mut value = serde_json::to_value(details).ok()?;
    let secrets = Secrets::of(details);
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

/// A reported contact value, in lower case. `whole` ones are only replaced where they stand on their own, so that a
/// short one does not eat into other words.
struct Secret {
    text: Vec<char>,
    whole: bool,
}

struct Secrets {
    /// The longest first.
    values: Vec<Secret>,
    /// The digits of the reported phone number, when it has enough to tell it from a date.
    phone_digits: Option<String>,
}

/// One character in lower case, so that a position in the lowered text is the same position in the text.
fn lower(character: char) -> char {
    character.to_lowercase().next().unwrap_or(character)
}

impl Secrets {
    fn of(details: &Details) -> Secrets {
        let mut values = Vec::new();
        let mut add = |value: &str, whole: bool| {
            let text: Vec<char> = value.trim().chars().map(lower).collect();
            // A blank or one-character value would turn every such letter of a text into the mark.
            if text.len() >= 2 {
                let whole = whole || text.len() < 4;
                values.push(Secret { text, whole });
            }
        };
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
        for word in details.name.iter().flat_map(|name| name.split_whitespace()) {
            if word.chars().count() >= 3 {
                add(word, true);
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
        values.sort_by_key(|secret| std::cmp::Reverse(secret.text.len()));
        let phone_digits = details
            .phone
            .as_deref()
            .map(digits)
            .filter(|digits| digits.len() >= 7);
        Secrets {
            values,
            phone_digits,
        }
    }

    fn scrub_all(&self, value: &mut Value) {
        match value {
            Value::String(text) => *text = self.scrub(text),
            Value::Array(list) => list.iter_mut().for_each(|item| self.scrub_all(item)),
            Value::Object(map) => map.values_mut().for_each(|item| self.scrub_all(item)),
            _ => {}
        }
    }

    /// Removes the reported values, then anything that looks like a phone number, an address or a link.
    fn scrub(&self, text: &str) -> String {
        links(&self.phones(&self.repeats(text)))
    }

    fn repeats(&self, text: &str) -> String {
        let original: Vec<char> = text.chars().collect();
        let lowered: Vec<char> = original.iter().copied().map(lower).collect();
        let part_of_word = |index: usize| {
            lowered
                .get(index)
                .is_some_and(|next| next.is_alphanumeric())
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

    /// Replaces each run of digits and the marks phone numbers are written with, when it has 10 digits or more, or
    /// holds the reported number.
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
        let phone = found.chars().count() >= 10
            || self
                .phone_digits
                .as_deref()
                .is_some_and(|phone| found.contains(phone));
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
