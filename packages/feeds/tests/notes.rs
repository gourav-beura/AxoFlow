//! The notes the command prints on stderr.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

use axoflow_feeds::{Platform, skipped_note};

#[test]
fn one_skipped_posting_is_called_one_posting() {
    assert_eq!(
        skipped_note(Platform::Greenhouse, 1).as_deref(),
        Some("1 greenhouse posting had no usable title or URL and was skipped.")
    );
}

#[test]
fn several_skipped_postings_are_called_postings() {
    assert_eq!(
        skipped_note(Platform::Lever, 2).as_deref(),
        Some("2 lever postings had no usable title or URL and were skipped.")
    );
}

#[test]
fn no_skipped_postings_gives_no_note() {
    assert_eq!(skipped_note(Platform::Ashby, 0), None);
}
