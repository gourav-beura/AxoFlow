//! The criteria file: the person's `criteria` and `profile` sections. Its errors name the file, the setting and the
//! line, in words a person can act on. The core takes the parsed types only.

use std::fs;
use std::path::Path;

use axoflow_pipeline::{Criteria, Profile};
use serde::Deserialize;
use serde_json::Value;

use crate::locate::{Step, line_of};

/// The two sections of a criteria file.
#[derive(Debug, Clone, Default)]
pub struct Input {
    pub criteria: Criteria,
    pub profile: Profile,
}

/// A criteria file that cannot be used. `Display` is the message to show a person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CriteriaError {
    NotFound {
        file: String,
    },
    Unreadable {
        file: String,
        reason: String,
    },
    NotJson {
        file: String,
        line: usize,
        column: usize,
    },
    NotAnObject {
        file: String,
    },
    MissingSection {
        file: String,
        section: &'static str,
    },
    /// A setting has the wrong kind of value, or is missing. `message` is the whole line to show.
    Setting {
        message: String,
    },
}

impl core::fmt::Display for CriteriaError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::NotFound { file } => write!(
                f,
                "{file} does not exist. Check the path. A relative path is read from the folder you ran the command in."
            ),
            Self::Unreadable { file, reason } => write!(f, "{file} could not be read: {reason}."),
            Self::NotJson { file, line, column } => write!(
                f,
                "{file} is not valid JSON at line {line}, column {column}. Check for a missing comma, bracket or quote there."
            ),
            Self::NotAnObject { file } => write!(
                f,
                "{file} must hold one JSON object with a \"criteria\" section and a \"profile\" section."
            ),
            Self::MissingSection { file, section } => write!(
                f,
                "{file} has no \"{section}\" section, which is missing. Add it. packages/pipeline/criteria.example.json is an example."
            ),
            Self::Setting { message } => f.write_str(message),
        }
    }
}

impl core::error::Error for CriteriaError {}

#[derive(Deserialize)]
struct Sections {
    criteria: Criteria,
    profile: Profile,
}

/// Reads and checks the criteria file at `path`. `file` in the messages is the path as the person typed it.
pub fn load_criteria(path: &Path) -> Result<Input, CriteriaError> {
    let file = path.display().to_string();
    let text = fs::read_to_string(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => CriteriaError::NotFound { file: file.clone() },
        _ => CriteriaError::Unreadable {
            file: file.clone(),
            reason: error.to_string(),
        },
    })?;
    parse_criteria(&text, &file)
}

/// Checks the text of a criteria file. `file` names it in the messages.
pub fn parse_criteria(text: &str, file: &str) -> Result<Input, CriteriaError> {
    let value: Value = serde_json::from_str(text).map_err(|error| CriteriaError::NotJson {
        file: file.to_string(),
        line: error.line(),
        column: error.column(),
    })?;
    let object = value
        .as_object()
        .ok_or_else(|| CriteriaError::NotAnObject {
            file: file.to_string(),
        })?;
    for section in ["criteria", "profile"] {
        if object.get(section).is_none_or(Value::is_null) {
            return Err(CriteriaError::MissingSection {
                file: file.to_string(),
                section,
            });
        }
    }
    let sections: Sections = serde_path_to_error::deserialize(&value)
        .map_err(|error| setting_error(file, text, &value, &error))?;
    Ok(Input {
        criteria: sections.criteria,
        profile: sections.profile,
    })
}

/// Builds the message for a setting that failed to read. The path comes from serde, the kind of value found from the
/// file, and the expected kind from serde's wording, mapped to words.
fn setting_error(
    file: &str,
    text: &str,
    value: &Value,
    error: &serde_path_to_error::Error<serde_json::Error>,
) -> CriteriaError {
    let path = error.path().to_string();
    let steps: Vec<Step<'_>> = error
        .path()
        .iter()
        .filter_map(|segment| match segment {
            serde_path_to_error::Segment::Map { key } => Some(Step::Key(key)),
            serde_path_to_error::Segment::Seq { index } => Some(Step::Index(*index)),
            _ => None,
        })
        .collect();
    let line = line_of(text, &steps);
    let at = line
        .map(|line| format!(" (line {line})"))
        .unwrap_or_default();
    let inner = error.inner().to_string();
    let message = if let Some(key) = inner
        .strip_prefix("missing field `")
        .and_then(|rest| rest.strip_suffix('`'))
    {
        // The path already names the section that lacks the setting, so the line is the section's line.
        format!("{file}: {path} is missing the setting \"{key}\"{at}.")
    } else if let Some(expected) = inner
        .strip_prefix("invalid type: ")
        .and_then(|rest| rest.rsplit_once(", expected "))
    {
        let found = value_at(value, &steps)
            .map(found_words)
            .unwrap_or_else(|| "a different kind of value".into());
        format!(
            "{file}: {path} must be {}, but it is {}{at}.",
            expected_words(expected.1),
            found
        )
    } else {
        format!("{file}: {path} is not in the right form{at}.")
    };
    CriteriaError::Setting { message }
}

fn value_at<'a>(value: &'a Value, steps: &[Step<'_>]) -> Option<&'a Value> {
    steps.iter().try_fold(value, |current, step| match step {
        Step::Key(key) => current.get(*key),
        Step::Index(index) => current.get(*index),
    })
}

/// What the value is, in words: "the text "30"", "a number", "a list".
fn found_words(value: &Value) -> String {
    match value {
        Value::String(text) => {
            let shown: String = text.chars().take(60).collect();
            let more = if text.chars().count() > 60 { "..." } else { "" };
            format!("the text \"{shown}{more}\"")
        }
        Value::Number(number) => format!("the number {number}"),
        Value::Bool(flag) => flag.to_string(),
        Value::Null => "null".into(),
        Value::Array(_) => "a list".into(),
        Value::Object(_) => "an object".into(),
    }
}

/// serde's name for the expected type, in words. Unknown names give a general phrase rather than a Rust type name.
fn expected_words(expected: &str) -> &'static str {
    let name = expected.trim();
    if name.starts_with("a sequence") {
        "a list"
    } else if name.starts_with("a string") || name == "String" || name == "&str" {
        "text"
    } else if name.starts_with("a boolean") || name == "bool" {
        "true or false"
    } else if name.starts_with("a map") || name.starts_with("struct") {
        "an object"
    } else if matches!(
        name,
        "f32"
            | "f64"
            | "i8"
            | "i16"
            | "i32"
            | "i64"
            | "i128"
            | "isize"
            | "u8"
            | "u16"
            | "u32"
            | "u64"
            | "u128"
            | "usize"
    ) {
        "a number"
    } else {
        "a different kind of value"
    }
}
