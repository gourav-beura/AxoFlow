//! The email and password rules of an account. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::account::{check_email, check_password};

const EMAIL: &str = "ada.byron@example.com";

#[test]
fn an_email_is_trimmed_and_lower_cased() {
    assert_eq!(check_email("  Ada.Byron@Example.COM \n").unwrap(), EMAIL);
    assert_eq!(check_email("\u{feff}a@b").unwrap(), "a@b");
}

#[test]
fn an_email_needs_one_at_and_no_spaces_or_control_characters() {
    for text in [
        "",
        "ada",
        "@example.com",
        "ada@",
        "a@b@c",
        "ada byron@example.com",
        "ada\u{0}@example.com",
        "ada@exam\u{feff}ple.com",
    ] {
        let refused = check_email(text).unwrap_err();
        assert_eq!(refused.field, "email", "{text:?}");
    }
}

#[test]
fn an_email_holds_at_most_254_characters() {
    let at_limit = format!("{}@example.com", "é".repeat(242));
    assert_eq!(at_limit.chars().count(), 254);
    assert!(check_email(&at_limit).is_ok());
    assert!(check_email(&format!("a{at_limit}")).is_err());
}

#[test]
fn a_password_counts_characters_from_15_to_200() {
    assert!(check_password("ééééééééééééééa", EMAIL).is_ok());
    assert!(check_password("ééééééééééééea", EMAIL).is_err());
    assert!(check_password(&format!("{}b", "a".repeat(199)), EMAIL).is_ok());
    assert!(check_password(&format!("{}b", "a".repeat(200)), EMAIL).is_err());
}

#[test]
fn any_characters_are_allowed_and_nothing_is_trimmed() {
    for text in [
        "               x",
        "only lower case words here",
        "               ",
    ] {
        let outcome = check_password(text, EMAIL);
        // Fifteen spaces are one repeated character; the others are accepted as they are.
        assert_eq!(outcome.is_err(), text.trim().is_empty(), "{text:?}");
    }
}

#[test]
fn the_email_one_character_and_common_passwords_are_refused() {
    for text in [
        EMAIL,
        "ADA.BYRON@EXAMPLE.COM",
        "zzzzzzzzzzzzzzzzzzzz",
        "PasswordPassword",
        "123456789012345",
        "correcthorsebatterystaple",
    ] {
        let refused = check_password(text, EMAIL).unwrap_err();
        assert_eq!(refused.field, "password", "{text:?}");
        assert!(!refused.to_string().contains(text), "{refused}");
    }
}
