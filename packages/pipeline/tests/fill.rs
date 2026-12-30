//! The fill rules (docs/adr/0062-live-filling.md). Every value is invented.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::claim::ApplyQueue;
use axoflow_pipeline::fill::{
    Compare, Facts, FormField, Kind, Note, Offer, form_address, offer, plan,
};
use axoflow_pipeline::profile::Details;

fn facts() -> Facts<'static> {
    Facts {
        set_up: true,
        first_account: true,
        platform: "greenhouse",
        requisition_id: Some("4001"),
        queue: ApplyQueue::Started,
        taken_over: false,
        board: Some("greenhouse/acme"),
        has_profile: true,
        waiting: 0,
    }
}

#[test]
fn ac4_each_row_of_the_offer_table_in_order() {
    assert_eq!(offer(&facts()), Offer::CanStart);
    let cases = [
        (
            Facts {
                set_up: false,
                first_account: false,
                ..facts()
            },
            Offer::NotSetUp,
        ),
        (
            Facts {
                first_account: false,
                platform: "lever",
                ..facts()
            },
            Offer::NotYours,
        ),
        (
            Facts {
                platform: "lever",
                queue: ApplyQueue::CanAdd,
                ..facts()
            },
            Offer::NotSupported,
        ),
        (
            Facts {
                requisition_id: None,
                ..facts()
            },
            Offer::NotSupported,
        ),
        (
            Facts {
                requisition_id: Some("R-12"),
                ..facts()
            },
            Offer::NotSupported,
        ),
        (
            Facts {
                queue: ApplyQueue::Queued,
                board: None,
                ..facts()
            },
            Offer::NotApplied,
        ),
        (
            Facts {
                board: None,
                has_profile: false,
                ..facts()
            },
            Offer::NotListed,
        ),
        (
            Facts {
                board: Some("lever/acme"),
                ..facts()
            },
            Offer::NotListed,
        ),
        (
            Facts {
                has_profile: false,
                waiting: 100,
                ..facts()
            },
            Offer::NoProfile,
        ),
        (
            Facts {
                waiting: 100,
                ..facts()
            },
            Offer::Full,
        ),
        (
            Facts {
                waiting: 99,
                ..facts()
            },
            Offer::CanStart,
        ),
    ];
    for (given, expected) in cases {
        assert_eq!(offer(&given), expected, "{given:?}");
    }
}

#[test]
fn the_form_address_comes_from_the_board_and_the_requisition() {
    assert_eq!(
        form_address("greenhouse/acme", "4001").unwrap(),
        "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=4001"
    );
    assert_eq!(
        form_address("greenhouse/a b&token=1", "4001").unwrap(),
        "https://job-boards.greenhouse.io/embed/job_app?for=a%20b%26token%3D1&token=4001"
    );
    assert_eq!(form_address("greenhouse/", "4001"), None);
    assert_eq!(form_address("greenhouse/acme", "4001&x=1"), None);
}

fn field<'a>(key: &'a str, id: Option<&'a str>, label: &'a str, kind: Kind) -> FormField<'a> {
    FormField {
        key,
        id,
        label,
        kind,
    }
}

fn details() -> Details {
    Details {
        name: Some("Ada Lovelace".to_string()),
        email: Some("ada@example.com".to_string()),
        phone: Some("+1 555 010 0199".to_string()),
        linkedin: Some("https://linkedin.com/in/ada".to_string()),
        github: Some("https://github.com/ada".to_string()),
        website: Some("https://ada.example".to_string()),
        ..Details::default()
    }
}

fn form() -> Vec<FormField<'static>> {
    vec![
        field("f1", Some("first_name"), "First Name*", Kind::Text),
        field("f2", Some("last_name"), "Last Name*", Kind::Text),
        field("f3", Some("email"), "Email*", Kind::Email),
        field("f4", Some("country"), "Country*", Kind::Choice),
        field("f5", Some("phone"), "Phone*", Kind::Tel),
        field("f6", None, "Resume/CV*", Kind::File),
        field(
            "f7",
            Some("question_1"),
            "  LinkedIn   Profile * ",
            Kind::Text,
        ),
        field("f8", Some("question_2"), "GitHub URL", Kind::Url),
        field("f9", Some("question_3"), "Website", Kind::Text),
        field("f10", Some("question_4"), "Why us?", Kind::LongText),
    ]
}

#[test]
fn ac1_contact_details_are_planned_and_the_rest_is_left_with_a_reason() {
    let planned = plan(&form(), &details());
    let values: Vec<(&str, &str, Compare)> = planned
        .values
        .iter()
        .map(|value| (value.key.as_str(), value.value.as_str(), value.compare))
        .collect();
    assert_eq!(
        values,
        [
            ("f1", "Ada", Compare::Exact),
            ("f2", "Lovelace", Compare::Exact),
            ("f3", "ada@example.com", Compare::Exact),
            ("f5", "+1 555 010 0199", Compare::Digits),
            ("f7", "https://linkedin.com/in/ada", Compare::Exact),
            ("f8", "https://github.com/ada", Compare::Exact),
            ("f9", "https://ada.example", Compare::Exact),
        ]
    );
    let left: Vec<(&str, Note)> = planned
        .left
        .iter()
        .map(|field| (field.key.as_str(), field.note))
        .collect();
    assert_eq!(
        left,
        [
            ("f4", Note::Choice),
            ("f6", Note::File),
            ("f10", Note::Question)
        ]
    );
}

fn note_of(planned: &axoflow_pipeline::fill::Plan, key: &str) -> Option<Note> {
    planned
        .left
        .iter()
        .find(|field| field.key == key)
        .map(|field| field.note)
}

#[test]
fn ac5_a_name_that_is_not_two_words_is_left_for_you() {
    for name in ["Ada", "Ada King Lovelace"] {
        let given = Details {
            name: Some(name.to_string()),
            ..details()
        };
        let planned = plan(&form(), &given);
        assert_eq!(note_of(&planned, "f1"), Some(Note::NameUnclear), "{name}");
        assert_eq!(note_of(&planned, "f2"), Some(Note::NameUnclear), "{name}");
    }
}

#[test]
fn ac5_nothing_is_guessed() {
    let given = Details {
        name: None,
        phone: None,
        ..details()
    };
    let fields = [
        field("f1", Some("first_name"), "First Name", Kind::Text),
        field("f2", Some("phone"), "Phone", Kind::Tel),
        field("f3", None, "LinkedIn", Kind::Text),
        field("f4", None, "LinkedIn*", Kind::Text),
        field("f5", None, "Portfolio", Kind::Url),
        field("f6", None, "LinkedIn of a referee", Kind::Text),
        field("f7", Some("email"), "Email", Kind::LongText),
    ];
    let planned = plan(&fields, &given);
    assert!(planned.values.is_empty(), "{planned:?}");
    assert_eq!(note_of(&planned, "f1"), Some(Note::NotInProfile));
    assert_eq!(note_of(&planned, "f2"), Some(Note::NotInProfile));
    for key in ["f3", "f4", "f5", "f6", "f7"] {
        assert_eq!(note_of(&planned, key), Some(Note::Question), "{key}");
    }
}

#[test]
fn a_job_you_took_over_and_may_have_submitted_is_offered_no_fill() {
    let asked = Facts {
        taken_over: true,
        ..facts()
    };
    assert_eq!(offer(&asked), Offer::AnswerFirst);
    assert_eq!(Offer::AnswerFirst.as_str(), "answer_first");
    let submitted = Facts {
        queue: ApplyQueue::NotOffered,
        ..asked
    };
    assert_eq!(offer(&submitted), Offer::NotApplied);
}
