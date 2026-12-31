//! The rules of filling a whole form (docs/adr/0064-fill-the-whole-form.md). Every value is invented.

#![allow(
    clippy::unwrap_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::answers::{Key, Reply, check_key};
use axoflow_pipeline::fill::Kind;
use axoflow_pipeline::formfill::{
    Asked, Context, Control, Decision, Item, Reading, Source, Value, Why, Written, after_reading,
    check_written, country_named, decide, job_country,
};
use axoflow_pipeline::profile::Details;

fn item(label: &str, control: Control, options: &[&str]) -> Item {
    Item {
        key: "f1".to_string(),
        id: None,
        label: label.to_string(),
        kind: match control {
            Control::Input => Kind::Text,
            Control::Textarea => Kind::LongText,
            Control::File => Kind::File,
            _ => Kind::Choice,
        },
        control,
        options: options.iter().map(ToString::to_string).collect(),
        required: true,
        max_length: None,
        multiple: false,
        accepts_pdf: true,
    }
}

fn details() -> Details {
    let mut details = Details {
        name: Some("Zoe Example".to_string()),
        email: Some("zoe@example.com".to_string()),
        phone: Some("5550100199".to_string()),
        skills: vec!["SQL".to_string(), "Python".to_string()],
        ..Details::default()
    };
    details.address.city = Some("Chicago".to_string());
    details.address.region = Some("IL".to_string());
    details.address.country = Some("United States".to_string());
    details
}

fn answered(question: &str, country: Option<&str>, value: &str) -> (Key, Reply) {
    (
        check_key(question, country).unwrap(),
        Reply::Answered {
            values: vec![value.to_string()],
        },
    )
}

fn declined(question: &str, country: Option<&str>) -> (Key, Reply) {
    (check_key(question, country).unwrap(), Reply::Declined {})
}

fn one(item: &Item, answers: &[(Key, Reply)]) -> Decision {
    let details = details();
    let context = Context {
        details: &details,
        answers,
        company: Some("Acme"),
        location: None,
        has_resume: true,
    };
    decide(core::slice::from_ref(item), &context).remove(0)
}

fn chosen(decision: Decision) -> Vec<String> {
    match decision {
        Decision::Place {
            value: Value::Choose(options),
            ..
        } => options,
        other => panic!("not chosen: {other:?}"),
    }
}

fn left(decision: &Decision) -> Why {
    match decision {
        Decision::Leave { why, .. } => *why,
        other => panic!("not left: {other:?}"),
    }
}

const AUTHORIZED: &str = "Are you legally authorized to work in the United States?*";
const SPONSOR: &str = "Will you now or in the future require sponsorship to work in the US?";

#[test]
fn ac5_saved_answers_pick_only_what_clearly_means_them() {
    let yes_no = item(AUTHORIZED, Control::Combobox, &["Yes", "No"]);
    let us = [answered("work_authorized", Some("US"), "yes")];
    assert_eq!(chosen(one(&yes_no, &us)), ["Yes"]);
    // Another country's answer fills nothing.
    let canada = [answered("work_authorized", Some("CA"), "yes")];
    assert_eq!(left(&one(&yes_no, &canada)), Why::NoAnswer);
    assert_eq!(left(&one(&yes_no, &[])), Why::NoAnswer);
    // Declined: "prefer not to say" or nothing.
    let gender = item(
        "Gender",
        Control::Combobox,
        &["Male", "Female", "Decline To Self Identify"],
    );
    assert_eq!(
        chosen(one(&gender, &[declined("gender", Some("US"))])),
        ["Decline To Self Identify"]
    );
    assert_eq!(
        chosen(one(&gender, &[answered("gender", Some("US"), "female")])),
        ["Female"]
    );
    let without = item("Gender", Control::Combobox, &["Male", "Female"]);
    assert_eq!(
        left(&one(&without, &[declined("gender", Some("US"))])),
        Why::NoOption
    );
    let unmatched = item(AUTHORIZED, Control::Combobox, &["Sometimes", "Never"]);
    assert_eq!(left(&one(&unmatched, &us)), Why::NoOption);
}

#[test]
fn ac5_sponsorship_for_either_time_needs_a_yes_or_two_noes() {
    let field = item(SPONSOR, Control::Radio, &["Yes", "No"]);
    let now = |v| answered("sponsorship_now", Some("US"), v);
    let later = |v| answered("sponsorship_future", Some("US"), v);
    assert_eq!(chosen(one(&field, &[now("no"), later("yes")])), ["Yes"]);
    assert_eq!(chosen(one(&field, &[now("no"), later("no")])), ["No"]);
    assert_eq!(left(&one(&field, &[now("no")])), Why::NoAnswer);
}

#[test]
fn a_joined_negated_or_countryless_question_is_yours() {
    let us = [
        answered("work_authorized", Some("US"), "yes"),
        answered("sponsorship_now", Some("US"), "no"),
    ];
    for label in [
        "Are you authorized to work in the US and will you not need sponsorship?",
        "Are you authorized to work in the United States without sponsorship?",
        "Are you legally authorized to work in the country in which you are applying?",
        "Are you authorized to work in the United States or Canada?",
    ] {
        let field = item(label, Control::Combobox, &["Yes", "No"]);
        assert_eq!(left(&one(&field, &us)), Why::OnlyYou, "{label}");
    }
    assert_eq!(country_named("Do you want to work with us?"), None);
}

#[test]
fn rules_answer_how_heard_and_marketing_and_leave_consent() {
    let heard = item(
        "How did you initially hear about this job?*",
        Control::Combobox,
        &["LinkedIn", "Acme Careers Page", "Referral"],
    );
    assert_eq!(chosen(one(&heard, &[])), ["Acme Careers Page"]);
    let no_site = item(
        "How did you hear about us?",
        Control::Combobox,
        &["LinkedIn", "Referral"],
    );
    assert_eq!(left(&one(&no_site, &[])), Why::OnlyYou);
    let news = item(
        "Would you like to receive our newsletter?",
        Control::Radio,
        &["Yes", "No"],
    );
    assert_eq!(chosen(one(&news, &[])), ["No"]);
    for label in [
        "I consent to the privacy policy",
        "Signature",
        "I acknowledge the above",
    ] {
        let field = item(label, Control::Checkbox, &[label]);
        assert_eq!(left(&one(&field, &[])), Why::OnlyYou, "{label}");
    }
}

#[test]
fn location_is_placed_from_the_address_with_each_part_to_match() {
    let field = item("Location (City)*", Control::Combobox, &[]);
    let Decision::Place {
        value: Value::Search {
            query,
            retry,
            matches,
        },
        source,
    } = one(&field, &[])
    else {
        panic!("not searched");
    };
    assert_eq!((query.as_str(), source), ("Chicago", Source::Profile));
    assert_eq!(retry.as_deref(), Some("Chicago IL"));
    assert!(matches[1].contains(&"illinois".to_string()));
    assert!(matches[2].contains(&"united states".to_string()));
    let country = item(
        "Country",
        Control::Combobox,
        &["Canada +1", "United States +1"],
    );
    assert_eq!(chosen(one(&country, &[])), ["United States +1"]);
}

fn details_with_street() -> Details {
    let mut details = details();
    details.address.street = Some("12 Invented Street".to_string());
    details.address.postal_code = Some("60601".to_string());
    details
}

fn decide_all(items: &[Item], details: &Details) -> Vec<Decision> {
    let context = Context {
        details,
        answers: &[],
        company: Some("Acme"),
        location: None,
        has_resume: true,
    };
    decide(items, &context)
}

fn text_of(decision: Decision) -> String {
    match decision {
        Decision::Place {
            value: Value::Text { text, .. },
            source: Source::Profile,
        } => text,
        other => panic!("not profile text: {other:?}"),
    }
}

fn searched(decision: &Decision) -> bool {
    matches!(
        decision,
        Decision::Place {
            value: Value::Search { .. },
            source: Source::Profile,
        }
    )
}

#[test]
fn address_and_street_are_placed_by_code() {
    let details = details_with_street();
    let address_box = item("Address*", Control::Combobox, &[]);
    let Decision::Place {
        value: Value::Search {
            query,
            retry,
            matches,
        },
        source,
    } = decide_all(core::slice::from_ref(&address_box), &details).remove(0)
    else {
        panic!("Address combobox was not searched");
    };
    assert_eq!((query.as_str(), source), ("Chicago", Source::Profile));
    assert_eq!(retry.as_deref(), Some("Chicago IL"));
    assert!(matches[1].contains(&"illinois".to_string()));

    for label in ["Street Address", "Street", "Address Line 1"] {
        let field = item(label, Control::Input, &[]);
        assert_eq!(
            text_of(decide_all(core::slice::from_ref(&field), &details).remove(0)),
            "12 Invented Street",
            "{label}"
        );
    }

    let with_city = [
        item("Address", Control::Input, &[]),
        item("City", Control::Input, &[]),
    ];
    let placed = decide_all(&with_city, &details);
    assert_eq!(text_of(placed[0].clone()), "12 Invented Street");
    assert_eq!(text_of(placed[1].clone()), "Chicago, IL, United States");

    for label in [
        "Address",
        "Home Address",
        "Current Address",
        "Mailing Address",
    ] {
        let field = item(label, Control::Input, &[]);
        assert_eq!(
            text_of(decide_all(core::slice::from_ref(&field), &details).remove(0)),
            "12 Invented Street, Chicago, IL, 60601",
            "{label}"
        );
    }

    let email = item("Email Address", Control::Input, &[]);
    assert!(
        !matches!(
            decide_all(core::slice::from_ref(&email), &details).remove(0),
            Decision::Place {
                source: Source::Profile,
                ..
            }
        ),
        "email address is not a street box"
    );

    let line2 = item("Address Line 2", Control::Input, &[]);
    assert_eq!(
        left(&decide_all(core::slice::from_ref(&line2), &details).remove(0)),
        Why::OnlyYou
    );

    let mut no_street = details.clone();
    no_street.address.street = None;
    let street = item("Street", Control::Input, &[]);
    assert_eq!(
        left(&decide_all(core::slice::from_ref(&street), &no_street).remove(0)),
        Why::NoAnswer
    );
}

#[test]
fn postal_code_is_placed_by_code() {
    let details = details_with_street();
    for label in ["Postal Code", "ZIP", "ZIP code"] {
        let field = item(label, Control::Input, &[]);
        assert_eq!(
            text_of(decide_all(core::slice::from_ref(&field), &details).remove(0)),
            "60601",
            "{label}"
        );
    }
    let mut none = details;
    none.address.postal_code = None;
    let zip = item("ZIP", Control::Input, &[]);
    assert_eq!(
        left(&decide_all(core::slice::from_ref(&zip), &none).remove(0)),
        Why::NoAnswer
    );
}

#[test]
fn a_native_location_select_chooses_one_city() {
    let details = details();
    let one_city = item("City", Control::Select, &["New York", "Chicago", "Remote"]);
    assert_eq!(
        chosen(decide_all(core::slice::from_ref(&one_city), &details).remove(0)),
        ["Chicago"]
    );
    let with_region = item(
        "Location",
        Control::Select,
        &[
            "Chicago, Indiana, United States",
            "Chicago, Illinois, United States",
        ],
    );
    assert_eq!(
        chosen(decide_all(core::slice::from_ref(&with_region), &details).remove(0)),
        ["Chicago, Illinois, United States"]
    );
    let two = item(
        "Location",
        Control::Select,
        &["Chicago", "Chicago, Illinois"],
    );
    assert_eq!(
        left(&decide_all(core::slice::from_ref(&two), &details).remove(0)),
        Why::NoOption
    );
}

#[test]
fn a_location_combobox_with_options_chooses_or_searches() {
    let details = details();
    let unique = item(
        "Location (City)*",
        Control::Combobox,
        &["Recent", "Chicago, Illinois, United States", "Boston"],
    );
    assert_eq!(
        chosen(decide_all(core::slice::from_ref(&unique), &details).remove(0)),
        ["Chicago, Illinois, United States"]
    );
    let none = item(
        "Current Location",
        Control::Combobox,
        &["New York", "Remote"],
    );
    assert!(searched(
        &decide_all(core::slice::from_ref(&none), &details).remove(0)
    ));
    let two = item(
        "City*",
        Control::Combobox,
        &["Chicago", "Chicago, Illinois"],
    );
    assert!(searched(
        &decide_all(core::slice::from_ref(&two), &details).remove(0)
    ));
    for label in ["Location (City)*", "City*", "Current Location", "Address*"] {
        let field = item(label, Control::Combobox, &[]);
        assert!(
            searched(&decide_all(core::slice::from_ref(&field), &details).remove(0)),
            "{label}"
        );
    }
    let mut named = item("Anything", Control::Combobox, &[]);
    named.id = Some("candidate-location".to_string());
    assert!(searched(
        &decide_all(core::slice::from_ref(&named), &details).remove(0)
    ));
}

#[test]
fn a_model_reading_is_checked_against_the_label() {
    let details = details();
    let answers = [answered("relocate", None, "yes")];
    let context = Context {
        details: &details,
        answers: &answers,
        company: None,
        location: None,
        has_resume: true,
    };
    let field = item("Open to moving?", Control::Combobox, &["Sure", "Nope"]);
    let reading = Reading {
        key: "f1".to_string(),
        asked: Asked::SavedAnswer,
        question: Some("relocate".to_string()),
        country: None,
        meanings: vec![(0, "yes".to_string()), (1, "no".to_string())],
    };
    assert_eq!(
        chosen(after_reading(&field, &context, Some(&reading))),
        ["Sure"]
    );
    // A country the label does not name is not taken from the model.
    let permit = Reading {
        question: Some("work_authorized".to_string()),
        country: Some("US".to_string()),
        ..reading.clone()
    };
    assert_eq!(
        left(&after_reading(&field, &context, Some(&permit))),
        Why::OnlyYou
    );
    assert_eq!(left(&after_reading(&field, &context, None)), Why::OnlyYou);
}

#[test]
fn ac6_a_written_answer_needs_evidence_the_profile_holds() {
    let text = item("What do you work with?", Control::Textarea, &[]);
    let profile = ["SQL", "Python"];
    let written = |text: &str, evidence: &[&str], options: &[usize]| Written {
        key: "f1".to_string(),
        options: options.to_vec(),
        text: Some(text.to_string()),
        evidence: evidence.iter().map(ToString::to_string).collect(),
    };
    assert!(
        check_written(
            &text,
            &written("I work with SQL.", &["SQL"], &[]),
            &profile,
            None
        )
        .is_ok()
    );
    assert!(
        check_written(
            &text,
            &written("I work with Go.", &["Go"], &[]),
            &profile,
            None
        )
        .is_err()
    );
    assert!(check_written(&text, &written("I work.", &[], &[]), &profile, None).is_err());
    let long = "a ".repeat(400);
    assert!(check_written(&text, &written(&long, &["SQL"], &[]), &profile, None).is_err());
    let mut short = text.clone();
    short.max_length = Some(5);
    assert!(
        check_written(
            &short,
            &written("I work with SQL.", &["SQL"], &[]),
            &profile,
            None
        )
        .is_err()
    );
    let menu = item("Main language?", Control::Combobox, &["Python", "Go"]);
    assert_eq!(
        check_written(&menu, &written("", &["Python"], &[0]), &profile, None),
        Ok(Value::Choose(vec!["Python".to_string()]))
    );
    assert!(check_written(&menu, &written("", &["Python"], &[7]), &profile, None).is_err());
    assert!(check_written(&menu, &written("", &[], &[1]), &profile, None).is_err());
}

#[test]
fn a_question_that_names_a_voluntary_or_marketing_word_is_not_placed_by_rule() {
    let answers = [
        answered("disability", Some("US"), "yes"),
        answered("veteran_status", Some("US"), "no"),
        answered("relocate", None, "no"),
    ];
    let context_details = details();
    let context = Context {
        details: &context_details,
        answers: &answers,
        company: Some("Acme"),
        location: None,
        has_resume: true,
    };
    for label in [
        "Will you require an accommodation for a disability?",
        "Have you built products for users with a disability?",
        "Are you a veteran?",
    ] {
        let field = item(label, Control::Radio, &["Yes", "No"]);
        let decision = decide(core::slice::from_ref(&field), &context).remove(0);
        assert_eq!(left(&decision), Why::OnlyYou, "{label}");
    }
    let experience = item(
        "Do you have B2B marketing experience?",
        Control::Radio,
        &["Yes", "No"],
    );
    let decision = decide(core::slice::from_ref(&experience), &context).remove(0);
    assert!(
        !matches!(decision, Decision::Place { .. }),
        "a marketing experience question was placed by rule: {decision:?}"
    );
    // The subscription box is still answered "no" by rule.
    let news = item(
        "Would you like to receive marketing emails?",
        Control::Radio,
        &["Yes", "No"],
    );
    assert_eq!(chosen(one(&news, &[])), ["No"]);
}

#[test]
fn a_standard_voluntary_question_in_question_form_is_answered_from_the_saved_answer() {
    let answers = [
        answered("hispanic_or_latino", Some("US"), "no"),
        declined("race", Some("US")),
        answered("veteran_status", Some("US"), "no"),
    ];
    let hispanic = item("Are you Hispanic/Latino?", Control::Radio, &["Yes", "No"]);
    assert_eq!(chosen(one(&hispanic, &answers)), ["No"]);
    let race = item(
        "Please identify your race",
        Control::Radio,
        &["Asian", "Prefer not to say"],
    );
    assert_eq!(chosen(one(&race, &answers)), ["Prefer not to say"]);
    let veteran = item(
        "Are you a protected veteran?",
        Control::Radio,
        &["Yes", "No"],
    );
    assert_eq!(chosen(one(&veteran, &answers)), ["No"]);
    let disability = item(
        "Do you have a disability (or previously had a disability)?",
        Control::Radio,
        &["Yes", "No"],
    );
    let answers = [answered("disability", Some("US"), "no")];
    assert_eq!(chosen(one(&disability, &answers)), ["No"]);
}

#[test]
fn a_history_or_skill_question_about_marketing_is_never_answered_by_rule() {
    for label in [
        "Have you managed email marketing programs?",
        "Are you proficient in email marketing tools?",
        "Have you run promotional events?",
        "Have you ever received marketing emails?",
        "Would you consider managing marketing email programs?",
    ] {
        let field = item(label, Control::Radio, &["Yes", "No"]);
        let decision = one(&field, &[]);
        assert!(
            !matches!(decision, Decision::Place { .. }),
            "{label} was placed by rule: {decision:?}"
        );
    }
    let newsletter = item(
        "Would you like our newsletter?",
        Control::Radio,
        &["Yes", "No"],
    );
    assert_eq!(chosen(one(&newsletter, &[])), ["No"]);
    let subscribe = item(
        "Would you like to receive marketing emails from partners?",
        Control::Radio,
        &["Yes", "No"],
    );
    assert_eq!(chosen(one(&subscribe, &[])), ["No"]);
}

#[test]
fn a_request_to_send_marketing_or_alerts_is_answered_no() {
    for label in [
        "Would you like to receive our newsletter?",
        "Would you like our newsletter?",
        "May we send you marketing emails?",
        "Can we contact you with marketing communications?",
        "Would you like to receive marketing emails from partners?",
        "Do you want to receive job alerts?",
        "Would you like to join our talent community?",
        "Subscribe to our newsletter",
        "Sign up for job alerts",
        "Job alerts",
        "Would you like to receive updates about future job opportunities?",
        "Would you like to receive our newsletter? (optional)",
        "Newsletter subscription",
    ] {
        let field = item(label, Control::Radio, &["Yes", "No"]);
        assert_eq!(chosen(one(&field, &[])), ["No"], "{label}");
    }
}

#[test]
fn a_question_about_the_candidate_that_names_updates_or_marketing_is_left() {
    for label in [
        "Are you willing to receive regular feedback and updates from your manager?",
        "Are you able to receive on-call updates at night?",
        "Would you like to receive on-call updates at night?",
        "Have you managed email marketing programs?",
        "Do you have experience sending marketing communications?",
        "Are you able to send marketing emails to customers?",
        "Would you like to join our newsletter team?",
        "Can we contact you with questions about your marketing experience?",
        "Marketing communications: do you have 3+ years of experience?",
        "Marketing communications - do you have experience?",
        "Marketing communications & PR experience",
        "Marketing communications and PR experience",
        "Marketing communication (marcom) experience",
        "Newsletter/content writing experience",
        "Newsletter-writing experience",
        "Marketing materials, have you designed them?",
        "Are you interested in marketing communications and sales?",
        "A marketing communications and brand role is on site. Are you able to work there?",
        "Job alerts (PagerDuty) - are you willing to be on call?",
        "Would you like to join marketing communications and sales?",
    ] {
        let field = item(label, Control::Radio, &["Yes", "No"]);
        let decision = one(&field, &[]);
        assert!(
            !matches!(decision, Decision::Place { .. }),
            "{label} was placed by rule: {decision:?}"
        );
    }
}

/// An item with its own key, for a form of several fields.
fn keyed(key: &str, label: &str, control: Control, options: &[&str]) -> Item {
    Item {
        key: key.to_string(),
        ..item(label, control, options)
    }
}

/// Decides one form with the given company and job location.
fn decide_at(
    items: &[Item],
    answers: &[(Key, Reply)],
    company: Option<&str>,
    location: Option<&str>,
) -> Vec<Decision> {
    let details = details();
    let context = Context {
        details: &details,
        answers,
        company,
        location,
        has_resume: true,
    };
    decide(items, &context)
}

const WORK_IN_COUNTRY: &str =
    "Are you legally authorized to work in the country where this job is located?*";
const SPONSOR_IN_COUNTRY: &str = "Will you now or in the future require visa sponsorship?*";

#[test]
fn the_job_country_answers_an_authority_question_that_names_no_country() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("sponsorship_now", Some("US"), "no"),
        answered("sponsorship_future", Some("US"), "no"),
    ];
    let items = [
        keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]),
        keyed("b", SPONSOR_IN_COUNTRY, Control::Combobox, &["Yes", "No"]),
    ];
    let decided = decide_at(&items, &answers, Some("Acme"), Some("New York City"));
    assert_eq!(chosen(decided[0].clone()), ["Yes"]);
    assert_eq!(chosen(decided[1].clone()), ["No"]);
}

#[test]
fn no_single_country_from_the_job_leaves_the_question_to_the_person() {
    let answers = [answered("work_authorized", Some("US"), "yes")];
    let item = keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]);
    for location in [
        None,
        Some("Remote"),
        Some("New York, NY · Toronto, ON"),
        Some("Berlin, DE"),
        Some("Bangalore, IN"),
    ] {
        let decided = decide_at(
            core::slice::from_ref(&item),
            &answers,
            Some("Acme"),
            location,
        );
        assert_eq!(left(&decided[0]), Why::OnlyYou, "location {location:?}");
    }
}

#[test]
fn a_job_in_a_country_with_no_saved_answer_is_left() {
    let answers = [answered("work_authorized", Some("US"), "yes")];
    let item = keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]);
    let decided = decide_at(
        core::slice::from_ref(&item),
        &answers,
        Some("Acme"),
        Some("Toronto, ON"),
    );
    assert_eq!(left(&decided[0]), Why::NoAnswer);
}

#[test]
fn a_country_named_in_the_label_wins_and_an_unlisted_one_is_left() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("work_authorized", Some("CA"), "no"),
    ];
    let canada = keyed(
        "a",
        "Are you authorized to work in Canada?",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(
        core::slice::from_ref(&canada),
        &answers,
        Some("Acme"),
        Some("New York City"),
    );
    assert_eq!(chosen(decided[0].clone()), ["No"]);

    let swiss = keyed(
        "a",
        "Are you authorized to work in Switzerland?",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(
        core::slice::from_ref(&swiss),
        &answers,
        Some("Acme"),
        Some("New York City"),
    );
    assert_eq!(left(&decided[0]), Why::OnlyYou);
}

#[test]
fn an_h1b_question_is_left_for_a_job_outside_the_united_states() {
    let answers = [answered("sponsorship_now", Some("CA"), "yes")];
    let item = keyed(
        "a",
        "Will you require H-1B sponsorship?",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(
        core::slice::from_ref(&item),
        &answers,
        Some("Acme"),
        Some("Toronto, ON"),
    );
    assert_eq!(left(&decided[0]), Why::OnlyYou);
}

#[test]
fn the_three_voluntary_headings_take_the_saved_answer() {
    let answers = [
        answered("veteran_status", Some("US"), "no"),
        answered("race", Some("US"), "asian"),
        answered("gender", Some("US"), "female"),
    ];
    let veteran = keyed(
        "v",
        "Voluntary Self-Identification of Veteran Status (Select one)",
        Control::Combobox,
        &[
            "I identify as one or more of the classifications of protected veteran",
            "I am not a protected veteran",
            "I don't wish to answer",
        ],
    );
    let gender = keyed(
        "g",
        "Voluntary Self-Identification of Gender and Gender Identity (Select one)",
        Control::Combobox,
        &["Man", "Woman", "I don't wish to answer"],
    );
    let race = Item {
        multiple: true,
        ..keyed(
            "r",
            "Voluntary Self-Identification of Race/Ethnicity (Check all that apply)",
            Control::Checkbox,
            &[
                "Asian",
                "Black or African American",
                "Decline to self-identify",
            ],
        )
    };
    let decided = decide_at(&[veteran, gender, race], &answers, Some("Acme"), None);
    assert_eq!(chosen(decided[0].clone()), ["I am not a protected veteran"]);
    assert_eq!(chosen(decided[1].clone()), ["Woman"]);
    assert_eq!(chosen(decided[2].clone()), ["Asian"]);
}

#[test]
fn a_voluntary_heading_with_no_saved_answer_or_two_matching_options_is_left() {
    let answers = [answered("gender", Some("US"), "female")];
    let gender = keyed(
        "g",
        "Voluntary Self-Identification of Gender and Gender Identity (Select one)",
        Control::Combobox,
        &["Woman", "Transgender woman", "I don't wish to answer"],
    );
    let decided = decide_at(core::slice::from_ref(&gender), &answers, Some("Acme"), None);
    assert_eq!(left(&decided[0]), Why::NoOption);
    let veteran = keyed(
        "v",
        "Voluntary Self-Identification of Veteran Status (Select one)",
        Control::Combobox,
        &["I am not a protected veteran"],
    );
    let decided = decide_at(
        core::slice::from_ref(&veteran),
        &answers,
        Some("Acme"),
        None,
    );
    assert_eq!(left(&decided[0]), Why::NoAnswer);
}

#[test]
fn the_talent_community_question_is_answered_no_for_this_company() {
    let label = "Select 'Yes' to join Braze's Talent Community and receive newsletters to help you stay up to date on career-related news, events and opportunities at Braze. *";
    let item = keyed("t", label, Control::Combobox, &["Yes", "No"]);
    let decided = decide_at(core::slice::from_ref(&item), &[], Some("Braze"), None);
    assert_eq!(
        decided[0],
        Decision::Place {
            source: Source::Rule,
            value: Value::Choose(vec!["No".to_string()])
        }
    );
    let curly = keyed(
        "t",
        "Select \u{201c}Yes\u{201d} to join Braze\u{2019}s Talent Community and receive newsletters.",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(core::slice::from_ref(&curly), &[], Some("Braze"), None);
    assert_eq!(chosen(decided[0].clone()), ["No"]);
    let other = keyed(
        "t",
        "Select 'Yes' to join Acme's Talent Community and receive newsletters.",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(core::slice::from_ref(&other), &[], Some("Braze"), None);
    assert_eq!(left(&decided[0]), Why::OnlyYou);
    let panel = keyed(
        "t",
        "Select 'Yes' to join our interview panel and answer questions.",
        Control::Combobox,
        &["Yes", "No"],
    );
    let decided = decide_at(core::slice::from_ref(&panel), &[], Some("Braze"), None);
    assert_eq!(left(&decided[0]), Why::OnlyYou);
}

#[test]
fn the_school_is_typed_and_its_exact_name_is_the_one_chosen() {
    let mut details = details();
    details.education = vec![axoflow_pipeline::profile::Education {
        school: Some("University of Michigan - Ann Arbor".to_string()),
        ..Default::default()
    }];
    let item = keyed("s", "School", Control::Combobox, &[]);
    let context = Context {
        details: &details,
        answers: &[],
        company: Some("Acme"),
        location: None,
        has_resume: true,
    };
    let decided = decide(core::slice::from_ref(&item), &context);
    assert_eq!(
        decided[0],
        Decision::Place {
            source: Source::Profile,
            value: Value::Exact {
                query: "University of Michigan - Ann Arbor".to_string(),
                name: "University of Michigan - Ann Arbor".to_string(),
            },
        }
    );
    let no_school = Details::default();
    let context = Context {
        details: &no_school,
        ..context
    };
    let decided = decide(core::slice::from_ref(&item), &context);
    assert_eq!(left(&decided[0]), Why::NoAnswer);
}

#[test]
fn a_follow_up_box_whose_condition_does_not_hold_is_not_needed() {
    let heard = keyed(
        "h",
        "How did you hear about this job?",
        Control::Combobox,
        &[
            "Braze careers site",
            "LinkedIn",
            "Braze Employee",
            "Conference / Event / Career Fair",
            "Other",
        ],
    );
    let follow = Item {
        required: false,
        ..keyed(
            "f",
            "If you chose Braze Employee, Conference / Event / Career Fair, or Other, please specify here:",
            Control::Input,
            &[],
        )
    };
    let decided = decide_at(&[heard.clone(), follow.clone()], &[], Some("Braze"), None);
    assert_eq!(
        decided[1],
        Decision::Leave {
            source: Source::Rule,
            why: Why::NotNeeded
        }
    );

    let required = Item {
        required: true,
        ..follow.clone()
    };
    let decided = decide_at(&[heard.clone(), required], &[], Some("Braze"), None);
    assert_ne!(
        decided[1],
        Decision::Leave {
            source: Source::Rule,
            why: Why::NotNeeded
        }
    );

    let no_rule = keyed(
        "h",
        "How did you hear about this job?",
        Control::Combobox,
        &["LinkedIn", "Other"],
    );
    let decided = decide_at(&[no_rule, follow], &[], Some("Braze"), None);
    assert_ne!(
        decided[1],
        Decision::Leave {
            source: Source::Rule,
            why: Why::NotNeeded
        }
    );
}

#[test]
fn a_label_that_names_another_place_or_company_site_is_left_even_without_a_country_word() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("sponsorship_now", Some("US"), "no"),
    ];
    for label in [
        "Are you legally authorized to work within Switzerland?",
        "Are you eligible to work within the European Union?",
        "Are you legally authorized to work throughout Europe?",
        "Are you authorized to work at our London office?",
        "Do you currently hold Canadian work authorization?",
        "Are you authorized to work for our Israeli entity?",
        "Will you require sponsorship for a Swiss work visa?",
        "Will you require a Schengen visa or sponsorship to work at our Zurich office?",
    ] {
        let item = keyed("a", label, Control::Combobox, &["Yes", "No"]);
        let decided = decide_at(
            core::slice::from_ref(&item),
            &answers,
            Some("Acme"),
            Some("New York City"),
        );
        assert_eq!(left(&decided[0]), Why::OnlyYou, "{label}");
    }
}

#[test]
fn a_job_that_names_two_countries_or_a_choice_of_them_has_no_country() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("sponsorship_now", Some("US"), "no"),
    ];
    let item = keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]);
    for location in [
        "US / UK",
        "New York or London",
        "Remote (US or Germany)",
        "New York, NY or London, United Kingdom",
        "United States, India",
        "New York, NY · London, United Kingdom",
    ] {
        let decided = decide_at(
            core::slice::from_ref(&item),
            &answers,
            Some("Acme"),
            Some(location),
        );
        assert_eq!(left(&decided[0]), Why::OnlyYou, "location {location:?}");
    }
    let decided = decide_at(
        core::slice::from_ref(&item),
        &answers,
        Some("Acme"),
        Some("Remote - US"),
    );
    assert_eq!(chosen(decided[0].clone()), ["Yes"]);
}

#[test]
fn a_location_with_any_part_outside_one_known_country_has_no_country() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("sponsorship_now", Some("US"), "no"),
        answered("work_authorized", Some("CA"), "no"),
        answered("sponsorship_now", Some("CA"), "yes"),
    ];
    let item = keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]);
    for location in [
        "US/Canada",
        "US, Canada",
        "Canada / US",
        "Remote - US/Canada",
        "New York / London",
        "New York, NY / London",
        "London / New York, NY",
        "NYC / London",
        "New York, NY & Paris",
        "Toronto, ON / London",
        "New York, London",
        "New York, London, USA",
        "Austin, TX · London",
        "New York or London",
        "New York and London",
        "Remote, London",
    ] {
        let decided = decide_at(
            core::slice::from_ref(&item),
            &answers,
            Some("Acme"),
            Some(location),
        );
        assert_eq!(left(&decided[0]), Why::OnlyYou, "location {location:?}");
    }
    for location in ["Austin, TX", "New York, NY, USA", "Remote - US"] {
        let decided = decide_at(
            core::slice::from_ref(&item),
            &answers,
            Some("Acme"),
            Some(location),
        );
        assert_eq!(chosen(decided[0].clone()), ["Yes"], "location {location:?}");
    }
}

#[test]
fn a_saved_target_city_counts_only_as_its_own_city_and_a_code_only_place_only_when_targeted() {
    let answers = [
        answered("work_authorized", Some("US"), "yes"),
        answered("target_locations", None, "San Francisco, CA"),
    ];
    let item = keyed("a", WORK_IN_COUNTRY, Control::Combobox, &["Yes", "No"]);
    let decided = decide_at(
        core::slice::from_ref(&item),
        &answers,
        Some("Acme"),
        Some("South San Francisco, CA"),
    );
    assert_eq!(left(&decided[0]), Why::OnlyYou);
    let decided = decide_at(
        core::slice::from_ref(&item),
        &answers,
        Some("Acme"),
        Some("San Francisco, CA"),
    );
    assert_eq!(chosen(decided[0].clone()), ["Yes"]);

    let berlin = [
        answered("work_authorized", Some("US"), "yes"),
        answered("target_locations", None, "Berlin"),
    ];
    let decided = decide_at(
        core::slice::from_ref(&item),
        &berlin,
        Some("Acme"),
        Some("Berlin, DE"),
    );
    assert_eq!(chosen(decided[0].clone()), ["Yes"]);
    let untargeted = [answered("work_authorized", Some("US"), "yes")];
    let decided = decide_at(
        core::slice::from_ref(&item),
        &untargeted,
        Some("Acme"),
        Some("Berlin, DE"),
    );
    assert_eq!(left(&decided[0]), Why::OnlyYou);
}

#[test]
fn a_school_menu_that_shows_other_options_is_typed_and_matched_as_a_whole() {
    let mut details = details();
    details.education = vec![axoflow_pipeline::profile::Education {
        school: Some("University of Michigan - Ann Arbor".to_string()),
        ..Default::default()
    }];
    let context = Context {
        details: &details,
        answers: &[],
        company: Some("Acme"),
        location: None,
        has_resume: true,
    };
    let shown = keyed(
        "s",
        "School",
        Control::Combobox,
        &[
            "Michigan State University",
            "University of Michigan - Dearborn",
        ],
    );
    let decided = decide(core::slice::from_ref(&shown), &context);
    assert_eq!(
        decided[0],
        Decision::Place {
            source: Source::Profile,
            value: Value::Exact {
                query: "University of Michigan - Ann Arbor".to_string(),
                name: "University of Michigan - Ann Arbor".to_string(),
            },
        }
    );
    let two = keyed(
        "s",
        "School",
        Control::Combobox,
        &[
            "University of Michigan - Ann Arbor",
            "University of Michigan - Ann Arbor",
        ],
    );
    let decided = decide(core::slice::from_ref(&two), &context);
    assert!(matches!(
        decided[0],
        Decision::Place {
            value: Value::Exact { .. },
            ..
        }
    ));
}

#[test]
fn a_follow_up_box_is_judged_again_from_what_the_earlier_field_holds() {
    use axoflow_pipeline::formfill::settle_follow_ups;
    let heard = keyed(
        "h",
        "How did you hear about this job?",
        Control::Combobox,
        &[
            "Braze careers site",
            "LinkedIn",
            "Braze Employee",
            "Conference / Event / Career Fair",
            "Other",
        ],
    );
    let follow = Item {
        required: false,
        ..keyed(
            "f",
            "If you chose Braze Employee, Conference / Event / Career Fair, or Other, please specify here:",
            Control::Input,
            &[],
        )
    };
    let items = [heard, follow];
    let decided = decide_at(&items, &[], Some("Braze"), None);
    let not_needed = Decision::Leave {
        source: Source::Rule,
        why: Why::NotNeeded,
    };
    assert_eq!(decided[1], not_needed);

    // The earlier field is in the form: the box stays not needed.
    let mut kept = decided.clone();
    settle_follow_ups(&items, &mut kept, &[true, true]);
    assert_eq!(kept[1], not_needed);

    // The earlier field was left, or failed the check: the box is counted as left.
    for in_form in [[false, true], [false, false]] {
        let mut settled = decided.clone();
        settle_follow_ups(&items, &mut settled, &in_form);
        assert_eq!(left(&settled[1]), Why::OnlyYou, "{in_form:?}");
    }

    // The earlier field chose one of the named options: the box is counted.
    let mut chose = decided.clone();
    chose[0] = Decision::Place {
        source: Source::Rule,
        value: Value::Choose(vec!["Braze Employee".to_string()]),
    };
    settle_follow_ups(&items, &mut chose, &[true, true]);
    assert_eq!(left(&chose[1]), Why::OnlyYou);
}

#[test]
fn a_second_place_behind_any_sign_or_word_leaves_the_job_with_no_country() {
    for location in [
        "New York - London",
        "New York – London",
        "New York — London",
        "New York-London",
        "NYC - London",
        "London - New York, NY",
        "US - London",
        "Canada - London",
        "Austin, TX - London",
        "Remote - US - London",
        "New York (London)",
        "New York, NY (London)",
        "US (London)",
        "New York to London",
        "New York to London, UK",
        "London to New York, NY",
        "New York & London",
        "Austin, TX & London",
        "New York/London",
        "New York + London",
        "New York or London, UK",
        "London and New York, NY",
        "New York, NY and Remote in London",
        "New York x London",
        "New York → London",
        "New York: London",
        "London New York, NY",
        "London, New York",
        "New York, London",
        "London, USA",
        "Toronto, United States",
        "London, New York, NY",
        "Ontario, New York",
        "Tbilisi, Georgia",
        "Georgia",
        "New York, Canada",
        "Canada, NY",
        "US, Canada",
        "New York, NY · London",
        "Remote or Hybrid",
        "Remote in the US",
        "Hybrid",
        "Remote · Hybrid",
        "Israel, US",
        "Israel, NY",
        "Israel. New York, NY",
        "China, USA",
        "England, United States",
        "Europe, US",
        "EMEA, NY",
        "LATAM, TX",
        "Latin America, US",
        "U.K., US",
        "Nairobi, US",
        "Nairobi, Canada",
        "Switzerland, Canada",
        "Anywhere, US",
        "Worldwide, Canada",
        "Remote Europe, US",
        "Remote-Israel, US",
        "US, NY, Israel",
        "USA, CA, China",
        "Israel, TX, US",
        "TX, ON",
        "NY, ON",
        "New York, ON",
        "Washington, BC",
        "BC, WA",
        "Alberta, TX",
        "TX, Ontario, Canada",
        "New York, ON, Canada",
        "NY, Remote, ON",
        "Perth, WA",
        "Perth, WA, Remote",
        "Darwin, NT",
        "Milan, MI",
        "Amsterdam, NH",
        "New York ㅡ Nairobi, NY",
        "New York ǀ Nairobi, NY",
    ] {
        assert_eq!(job_country(location, &[]), None, "location {location:?}");
    }
}

#[test]
fn remote_and_hybrid_leave_a_job_in_its_one_country() {
    for (location, country) in [
        ("US, Remote", "US"),
        ("New York, NY, Remote", "US"),
        ("Austin, TX, Hybrid", "US"),
        ("New York, NY, United States, Remote", "US"),
        ("Remote - US", "US"),
        ("Remote – US", "US"),
        ("US - Remote", "US"),
        ("Remote (US)", "US"),
        ("New York, NY (Hybrid)", "US"),
        ("Hybrid - Austin, TX", "US"),
        ("New York, NY · Remote", "US"),
        ("CAN, BC, Remote", "CA"),
        ("USA, UT, Salt Lake City", "US"),
        ("Toronto, Ontario, CA", "CA"),
        ("London, Ontario", "CA"),
        ("London, ON", "CA"),
        ("Jersey City, NJ", "US"),
        ("Montréal, QC", "CA"),
        ("London, United Kingdom", "GB"),
        ("California, United States", "US"),
        ("Washington, D.C.", "US"),
        ("Atlanta, Georgia, USA", "US"),
        ("New York City", "US"),
        ("NYC", "US"),
    ] {
        assert_eq!(
            job_country(location, &[]),
            Some(country),
            "location {location:?}"
        );
    }
}

#[test]
fn a_saved_target_city_in_another_place_does_not_unlock_a_state_code() {
    for (location, target) in [
        ("Berlin, DE", "Berlin, Germany"),
        ("Bangalore, IN", "Bangalore, India"),
        ("Toronto, CA", "Toronto, Canada"),
        ("Toronto, CA", "Toronto, ON"),
    ] {
        let targets = [target.to_string()];
        assert_eq!(
            job_country(location, &targets),
            None,
            "{location} / {target}"
        );
    }
    for target in [
        "San Francisco",
        "San Francisco, CA",
        "San Francisco, California",
        "San Francisco, CA, USA",
    ] {
        let targets = [target.to_string()];
        assert_eq!(
            job_country("San Francisco, CA", &targets),
            Some("US"),
            "{target}"
        );
    }
}
