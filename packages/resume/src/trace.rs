//! What a reading records about itself (docs/adr/0055-langfuse-traces.md). The PDF is never part of it: only its size.
//! The answer is recorded from what the app keeps of it (`read_details`), with the contact details replaced, because
//! only this crate knows the reply's shape. A text that may still hold a passport, ID or Social Security number is left
//! out whole. Removing too much is accepted; leaving a contact value or such a number in is not.

use anthropic::types::beta::messages::{BetaContentBlock, BetaIterationsUsageItem, BetaMessage};
use axoflow_pipeline::model_call::{Attempt, CANCELLED, ModelCall, Outcome, Tokens};
use axoflow_pipeline::profile::{Details, read_details};
use serde_json::Value;

use crate::redact::{REMOVED, Secrets};
use crate::request::{INSTRUCTION, INSTRUCTION_VERSION, MODEL};

const TASK: &str = "read-resume";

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
        batch: false,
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
