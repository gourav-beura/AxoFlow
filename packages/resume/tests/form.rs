//! The requests of filling a form (docs/adr/0064-fill-the-whole-form.md). Every value is invented.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::profile::Details;
use axoflow_resume::{SentField, form_block};

#[test]
fn ac9_no_contact_value_or_long_number_reaches_a_field_block() {
    let mut details = Details {
        name: Some("Zoe Example".to_string()),
        email: Some("zoe@example.com".to_string()),
        phone: Some("555 010 0199".to_string()),
        ..Details::default()
    };
    details.address.street = Some("12 Invented Street".to_string());
    details.address.postal_code = Some("60601".to_string());
    let block = form_block(
        &details,
        &[SentField {
            key: "f1".to_string(),
            label: "Confirm zoe@example.com or 555 010 0199, 12 Invented Street 60601".to_string(),
            options: vec!["Passport 123456789".to_string()],
            answer: Some("Write to zoe@example.com".to_string()),
            ..SentField::default()
        }],
    );
    for value in ["zoe@", "010 0199", "Invented Street", "60601", "123456789"] {
        assert!(!block.contains(value), "{value}: {block}");
    }
}

#[test]
fn a_place_named_in_a_label_reaches_the_block() {
    let mut details = Details {
        email: Some("zoe@example.com".to_string()),
        ..Details::default()
    };
    details.address.city = Some("Chicago".to_string());
    details.address.region = Some("Illinois".to_string());
    details.address.country = Some("United States".to_string());
    let block = form_block(
        &details,
        &[SentField {
            key: "f1".to_string(),
            label: "Pay expectation in the United States".to_string(),
            answer: Some("Based in Chicago, Illinois".to_string()),
            ..SentField::default()
        }],
    );
    for value in ["United States", "Chicago", "Illinois"] {
        assert!(block.contains(value), "{value}: {block}");
    }
}
