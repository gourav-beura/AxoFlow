//! The criteria file: the person's `criteria` and `profile` sections. Its errors name the file, the setting and the
//! line, in words a person can act on. The core takes the parsed types only.

use std::fs;
use std::path::Path;

use axoflow_pipeline::{Criteria, Profile};
use core::fmt;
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
    /// The file cannot be read. `reason` finishes the sentence, in plain words.
    Unreadable {
        file: String,
        reason: &'static str,
    },
    Empty {
        file: String,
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
    /// A setting has the wrong kind of value, or lacks a setting it needs. `path` is the setting, such as
    /// `criteria.maxAgeDays`, and `line` is its line in the person's file.
    Setting {
        file: String,
        path: String,
        line: Option<usize>,
        problem: Problem,
    },
}

/// What is wrong with a setting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Problem {
    /// The object lacks a setting it needs.
    Missing { key: &'static str },
    /// The setting holds a different kind of value from the one it needs.
    WrongKind { expected: Expected, found: Found },
}

/// The kind of value a setting needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Expected {
    Number,
    Text,
    Flag,
    List,
    Object,
}

/// The kind of value the file holds where a setting was expected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Found {
    Text(String),
    Number(String),
    Flag(bool),
    Null,
    List,
    Object,
}

impl fmt::Display for CriteriaError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound { file } => write!(
                f,
                "{file} does not exist. Check the path. A relative path is read from the folder you ran the command in."
            ),
            Self::Unreadable { file, reason } => write!(f, "{file} {reason}."),
            Self::Empty { file } => write!(
                f,
                "{file} is empty. Put the \"criteria\" and \"profile\" sections in it. packages/pipeline/criteria.example.json is an example."
            ),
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
                "{file} has no \"{section}\" section. Add it. packages/pipeline/criteria.example.json is an example."
            ),
            Self::Setting {
                file,
                path,
                line,
                problem,
            } => {
                let at = line
                    .map(|line| format!(" (line {line})"))
                    .unwrap_or_default();
                match problem {
                    Problem::Missing { key } => {
                        write!(f, "{file}: {path} is missing the setting \"{key}\"{at}.")
                    }
                    Problem::WrongKind { expected, found } => write!(
                        f,
                        "{file}: {path} must be {}, but it is {}{at}.",
                        expected_words(*expected),
                        found_words(found)
                    ),
                }
            }
        }
    }
}

impl core::error::Error for CriteriaError {}

/// The settings whose shape is checked before the file is read into the core's types, with the kind each one needs.
/// A parent comes before its children. An object lists the keys it cannot do without.
const SHAPES: &[(&str, Shape)] = &[
    ("criteria", Shape::Object { required: &[] }),
    ("criteria.titles", Shape::Object { required: &[] }),
    ("criteria.titles.include", Shape::TextList),
    ("criteria.titles.exclude", Shape::TextList),
    ("criteria.titles.targets", Shape::TextList),
    ("criteria.titles.adjacent", Shape::TextList),
    ("criteria.locations", Shape::Object { required: &[] }),
    ("criteria.locations.alwaysAllow", Shape::TextList),
    ("criteria.locations.block", Shape::TextList),
    ("criteria.locations.allow", Shape::TextList),
    ("criteria.excludeCompanies", Shape::TextList),
    ("criteria.maxAgeDays", Shape::Number),
    ("criteria.maxRequiredYears", Shape::Number),
    (
        "criteria.minSalary",
        Shape::Object {
            required: &["amount", "currency"],
        },
    ),
    ("criteria.minSalary.amount", Shape::Number),
    ("criteria.minSalary.currency", Shape::Text),
    ("criteria.prescoreThreshold", Shape::Number),
    ("profile", Shape::Object { required: &[] }),
    ("profile.skills", Shape::TextList),
    ("profile.years", Shape::Number),
    ("profile.stretchYears", Shape::Number),
    ("profile.needsSponsorship", Shape::Flag),
];

/// The kind of value one setting needs.
#[derive(Clone, Copy)]
enum Shape {
    Object { required: &'static [&'static str] },
    Number,
    Text,
    Flag,
    TextList,
}

#[derive(Deserialize)]
struct Sections {
    criteria: Criteria,
    profile: Profile,
}

/// Reads and checks the criteria file at `path`. `file` in the messages is the path as the person typed it.
pub fn load_criteria(path: &Path) -> Result<Input, CriteriaError> {
    let file = path.display().to_string();
    let text = fs::read_to_string(path).map_err(|error| {
        let reason = match error.kind() {
            std::io::ErrorKind::NotFound => {
                return CriteriaError::NotFound { file: file.clone() };
            }
            std::io::ErrorKind::IsADirectory => {
                "is a folder, not a criteria file. Give the path of the JSON file"
            }
            std::io::ErrorKind::PermissionDenied => {
                "could not be read, because its permissions do not allow it"
            }
            _ => "could not be read",
        };
        CriteriaError::Unreadable {
            file: file.clone(),
            reason,
        }
    })?;
    parse_criteria(&text, &file)
}

/// Checks the text of a criteria file. `file` names it in the messages.
pub fn parse_criteria(text: &str, file: &str) -> Result<Input, CriteriaError> {
    // Some editors save a byte-order mark first. It is not part of the JSON, and it does not move any line.
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.trim().is_empty() {
        return Err(CriteriaError::Empty {
            file: file.to_string(),
        });
    }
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
    check_shapes(&value, text, file)?;
    let sections = Sections::deserialize(&value).map_err(|_| CriteriaError::NotAnObject {
        file: file.to_string(),
    })?;
    Ok(Input {
        criteria: sections.criteria,
        profile: sections.profile,
    })
}

/// Checks each setting in `SHAPES` that the file holds. A list is not read as an object, and a missing key is named.
fn check_shapes(value: &Value, text: &str, file: &str) -> Result<(), CriteriaError> {
    for (path, shape) in SHAPES {
        let mut steps: Vec<Step<'_>> = Vec::new();
        let mut current = value;
        let mut present = true;
        for key in path.split('.') {
            match current.get(key) {
                Some(next) if !next.is_null() => {
                    steps.push(Step::Key(key));
                    current = next;
                }
                _ => {
                    present = false;
                    break;
                }
            }
        }
        if present {
            check_one(current, *shape, path, &mut steps, text, file)?;
        }
    }
    Ok(())
}

fn check_one<'a>(
    found: &'a Value,
    shape: Shape,
    path: &str,
    steps: &mut Vec<Step<'a>>,
    text: &str,
    file: &str,
) -> Result<(), CriteriaError> {
    let wrong = |steps: &[Step<'_>], path: String, expected: Expected, value: &Value| {
        CriteriaError::Setting {
            file: file.to_string(),
            path,
            line: line_of(text, steps),
            problem: Problem::WrongKind {
                expected,
                found: found_of(value),
            },
        }
    };
    match shape {
        Shape::Object { required } => {
            if !found.is_object() {
                return Err(wrong(steps, path.to_string(), Expected::Object, found));
            }
            for key in required {
                if found.get(*key).is_none_or(Value::is_null) {
                    return Err(CriteriaError::Setting {
                        file: file.to_string(),
                        path: path.to_string(),
                        line: line_of(text, steps),
                        problem: Problem::Missing { key },
                    });
                }
            }
        }
        Shape::Number if !found.is_number() => {
            return Err(wrong(steps, path.to_string(), Expected::Number, found));
        }
        Shape::Text if !found.is_string() => {
            return Err(wrong(steps, path.to_string(), Expected::Text, found));
        }
        Shape::Flag if !found.is_boolean() => {
            return Err(wrong(steps, path.to_string(), Expected::Flag, found));
        }
        Shape::TextList => {
            let Some(items) = found.as_array() else {
                return Err(wrong(steps, path.to_string(), Expected::List, found));
            };
            for (index, item) in items.iter().enumerate() {
                if !item.is_string() {
                    steps.push(Step::Index(index));
                    let error = wrong(steps, format!("{path}[{index}]"), Expected::Text, item);
                    return Err(error);
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn found_of(value: &Value) -> Found {
    match value {
        Value::String(text) => Found::Text(text.clone()),
        Value::Number(number) => Found::Number(number.to_string()),
        Value::Bool(flag) => Found::Flag(*flag),
        Value::Null => Found::Null,
        Value::Array(_) => Found::List,
        Value::Object(_) => Found::Object,
    }
}

/// What the value is, in words: "the text "30"", "the number 5", "a list".
fn found_words(found: &Found) -> String {
    match found {
        Found::Text(text) => {
            let shown: String = text.chars().take(60).collect();
            let more = if text.chars().count() > 60 { "..." } else { "" };
            format!("the text \"{shown}{more}\"")
        }
        Found::Number(number) => format!("the number {number}"),
        Found::Flag(flag) => flag.to_string(),
        Found::Null => "null".into(),
        Found::List => "a list".into(),
        Found::Object => "an object".into(),
    }
}

fn expected_words(expected: Expected) -> &'static str {
    match expected {
        Expected::Number => "a number",
        Expected::Text => "text",
        Expected::Flag => "true or false",
        Expected::List => "a list",
        Expected::Object => "an object",
    }
}
