//! AC9 and AC10, and the plain messages for a file that is missing or not JSON.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    clippy::panic,
    reason = "a test writes a temporary criteria file and fails by unwrapping, or panicking when the file is not refused"
)]

use std::fs;
use std::path::{Path, PathBuf};

use axoflow_feeds::{CriteriaError, Expected, Found, Problem, load_criteria, parse_criteria};

const FILE: &str = "private/criteria.json";

/// A criteria file with the two sections, one setting per line so the line numbers are easy to read.
fn valid() -> String {
    r#"{
  "criteria": {
    "titles": {
      "include": ["engineer*"],
      "targets": ["software engineer"]
    },
    "maxAgeDays": 90,
    "minSalary": { "amount": 130000, "currency": "USD" }
  },
  "profile": {
    "skills": ["typescript", "react", "node.js"],
    "years": 4
  }
}"#
    .to_string()
}

fn message(text: &str) -> String {
    match parse_criteria(text, FILE) {
        Err(error) => error.to_string(),
        Ok(_) => panic!("the file should be refused"),
    }
}

#[test]
fn a_wrong_number_names_the_setting_and_its_line() {
    let text = valid().replace("\"maxAgeDays\": 90", "\"maxAgeDays\": \"30\"");
    assert_eq!(
        message(&text),
        r#"private/criteria.json: criteria.maxAgeDays must be a number, but it is the text "30" (line 7)."#
    );
}

#[test]
fn a_wrong_value_deeper_in_the_file_is_named_the_same_way() {
    let text = valid().replace(r#""amount": 130000"#, r#""amount": "130000""#);
    assert_eq!(
        message(&text),
        r#"private/criteria.json: criteria.minSalary.amount must be a number, but it is the text "130000" (line 8)."#
    );
}

#[test]
fn a_wrong_list_item_names_its_index() {
    let text = valid().replace(r#""typescript", "react""#, r#""typescript", 5"#);
    let found = message(&text);
    assert!(
        found.starts_with(
            "private/criteria.json: profile.skills[1] must be text, but it is the number 5"
        ),
        "{found}"
    );
    assert!(found.ends_with("(line 11)."), "{found}");
}

#[test]
fn a_wrong_list_names_a_list() {
    let text = valid().replace(r#""include": ["engineer*"]"#, r#""include": "engineer*""#);
    let found = message(&text);
    assert!(
        found.contains("criteria.titles.include must be a list, but it is the text \"engineer*\""),
        "{found}"
    );
}

#[test]
fn a_missing_setting_is_named_with_its_section() {
    let text = valid().replace(r#", "currency": "USD""#, "");
    assert_eq!(
        message(&text),
        r#"private/criteria.json: criteria.minSalary is missing the setting "currency" (line 8)."#
    );
}

#[test]
fn no_message_has_a_rust_type_name_or_an_escaped_quote() {
    let texts = [
        valid().replace("\"maxAgeDays\": 90", "\"maxAgeDays\": \"30\""),
        valid().replace(r#""amount": 130000"#, r#""amount": true"#),
        valid().replace(r#""years": 4"#, r#""years": {}"#),
    ];
    for text in texts {
        let found = message(&text);
        for banned in [
            "f64",
            "struct",
            "invalid type",
            "Error:",
            "\\\"",
            "Criteria",
            "Profile",
        ] {
            assert!(!found.contains(banned), "{found} contains {banned}");
        }
    }
}

#[test]
fn a_missing_section_is_called_missing_and_the_example_is_named() {
    let without = valid().replace(r#""criteria": {"#, r#""other": {"#);
    let null = valid().replace(r#""profile": {"#, r#""profile": null, "old": {"#);
    for text in [without, null] {
        let found = message(&text);
        assert!(found.contains("has no"), "{found}");
    }
    let profile_missing = valid().replace(r#""profile": {"#, r#""extra": {"#);
    assert_eq!(
        message(&profile_missing),
        "private/criteria.json has no \"profile\" section. Add it. packages/pipeline/criteria.example.json is an example."
    );
}

#[test]
fn a_file_that_is_not_json_gives_the_line_and_column() {
    let text = "{\n  \"criteria\": {\n    \"maxAgeDays\" 90\n  }\n}";
    assert_eq!(
        message(text),
        "private/criteria.json is not valid JSON at line 3, column 18. Check for a missing comma, bracket or quote there."
    );
}

#[test]
fn a_file_that_is_not_an_object_is_refused_plainly() {
    assert_eq!(
        message("[1, 2]"),
        "private/criteria.json must hold one JSON object with a \"criteria\" section and a \"profile\" section."
    );
}

#[test]
fn the_example_criteria_file_is_valid() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../pipeline/criteria.example.json");
    let text = fs::read_to_string(path).expect("example criteria file");
    let input = parse_criteria(&text, "criteria.example.json").expect("the example is valid");
    assert!(input.criteria.max_age_days.is_some());
    assert!(input.profile.skills.is_some());
}

/// A scratch folder under the system temp folder, with a name that has a space in it.
fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir()
        .join(format!("axoflow feeds {}", std::process::id()))
        .join(name);
    fs::create_dir_all(&dir).expect("create scratch folder");
    dir
}

#[test]
fn a_path_with_a_space_loads_and_a_missing_file_is_named() {
    let dir = scratch("space");
    let file = dir.join("criteria.json");
    fs::write(&file, valid()).expect("write criteria");
    load_criteria(&file).expect("a path with a space works");

    let missing = dir.join("absent.json");
    let error = load_criteria(&missing).expect_err("the file does not exist");
    assert!(matches!(error, CriteriaError::NotFound { .. }), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with(&format!("{} does not exist.", missing.display()))
    );
    fs::remove_dir_all(&dir).expect("clean up");
}

#[test]
fn a_list_where_an_object_belongs_says_an_object_is_expected() {
    let titles = r#"{"criteria": {"titles": ["engineer", "developer"]}, "profile": {}}"#;
    assert_eq!(
        message(titles),
        r#"private/criteria.json: criteria.titles must be an object, but it is a list (line 1)."#
    );
    let locations = r#"{"criteria": {"locations": ["remote"]}, "profile": {}}"#;
    assert_eq!(
        message(locations),
        r#"private/criteria.json: criteria.locations must be an object, but it is a list (line 1)."#
    );
    let section = r#"{"criteria": ["a"], "profile": {}}"#;
    assert_eq!(
        message(section),
        r#"private/criteria.json: criteria must be an object, but it is a list (line 1)."#
    );
}

#[test]
fn an_empty_list_where_an_object_belongs_says_the_same() {
    for text in [
        r#"{"criteria": {"titles": []}, "profile": {}}"#,
        r#"{"criteria": [], "profile": {}}"#,
        r#"{"criteria": {"locations": []}, "profile": {}}"#,
    ] {
        let found = message(text);
        assert!(
            found.contains("must be an object, but it is a list"),
            "{found}"
        );
    }
}

#[test]
fn a_byte_order_mark_does_not_stop_a_valid_file() {
    let text = format!("\u{feff}{}", valid());
    parse_criteria(&text, FILE).expect("a file saved with a byte-order mark is valid");
}

#[test]
fn an_empty_file_says_it_is_empty() {
    assert_eq!(
        message(""),
        "private/criteria.json is empty. Put the \"criteria\" and \"profile\" sections in it. packages/pipeline/criteria.example.json is an example."
    );
}

#[test]
fn a_folder_is_named_as_a_folder() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let error = load_criteria(&dir).expect_err("a folder is not a criteria file");
    let found = error.to_string();
    assert!(
        found.contains("is a folder, not a criteria file"),
        "{found}"
    );
    assert!(!found.contains("os error"), "{found}");
}

#[test]
fn a_wrong_setting_is_a_typed_error_with_its_path_and_line() {
    let text = valid().replace("\"maxAgeDays\": 90", "\"maxAgeDays\": \"30\"");
    match parse_criteria(&text, FILE) {
        Err(CriteriaError::Setting {
            path,
            line,
            problem,
            ..
        }) => {
            assert_eq!(path, "criteria.maxAgeDays");
            assert_eq!(line, Some(7));
            assert_eq!(
                problem,
                Problem::WrongKind {
                    expected: Expected::Number,
                    found: Found::Text("30".to_string()),
                }
            );
        }
        other => panic!("expected a typed setting error, got {other:?}"),
    }
}

#[test]
fn a_file_saved_as_utf16_says_it_is_not_utf8_and_how_to_fix_it() {
    let dir = scratch("utf16");
    let file = dir.join("criteria.json");
    let mut bytes = vec![0xFF, 0xFE];
    bytes.extend(valid().encode_utf16().flat_map(u16::to_le_bytes));
    fs::write(&file, bytes).expect("write UTF-16 criteria");
    let message = load_criteria(&file)
        .expect_err("UTF-16 is refused")
        .to_string();
    assert!(message.contains("not UTF-8"), "{message}");
    assert!(message.contains("save it again as UTF-8"), "{message}");
    assert!(!message.contains("could not be read."), "{message}");
    fs::remove_dir_all(&dir).expect("clean up");
}

#[test]
fn a_file_saved_as_latin1_says_it_is_not_utf8_and_how_to_fix_it() {
    let dir = scratch("latin1");
    let file = dir.join("criteria.json");
    let text = valid().replace("typescript", "caf\u{e9}");
    let bytes: Vec<u8> = text
        .chars()
        .map(|c| if c == '\u{e9}' { 0xE9 } else { c as u8 })
        .collect();
    fs::write(&file, bytes).expect("write Latin-1 criteria");
    let message = load_criteria(&file)
        .expect_err("Latin-1 is refused")
        .to_string();
    assert!(message.contains("not UTF-8"), "{message}");
    assert!(message.contains("save it again as UTF-8"), "{message}");
    fs::remove_dir_all(&dir).expect("clean up");
}

#[test]
fn a_setting_written_twice_is_named_at_the_line_the_reader_used() {
    // The reader keeps the last value, so the wrong one is on line 8, not the first one on line 7.
    let text = valid().replace(
        "\"maxAgeDays\": 90,",
        "\"maxAgeDays\": 90,\n    \"maxAgeDays\": \"30\",",
    );
    assert_eq!(
        message(&text),
        r#"private/criteria.json: criteria.maxAgeDays must be a number, but it is the text "30" (line 8)."#
    );
}
