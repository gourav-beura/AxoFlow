//! The rules for application answers (AC3, AC6 and AC7). Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::answers::{
    Change, Kind, Problem, QUESTIONS, Refused, Reply, Scope, check_changes, check_countries,
    check_key, check_reply,
};

fn answered(values: &[&str]) -> Reply {
    Reply::Answered {
        values: values.iter().map(|value| value.to_string()).collect(),
    }
}

fn check(question: &str, country: Option<&str>, values: &[&str]) -> Result<Reply, Refused> {
    check_reply(check_key(question, country)?, answered(values))
}

fn problem(result: Result<Reply, Refused>) -> Problem {
    result.unwrap_err().problem
}

fn change(question: &str, country: Option<&str>, to: Option<Reply>) -> Change {
    Change {
        question: question.to_string(),
        country: country.map(str::to_string),
        from: None,
        to,
    }
}

#[test]
fn a_question_takes_only_the_country_its_scope_allows() {
    let refused = |question, country| check_key(question, country).unwrap_err().problem;
    assert_eq!(refused("salary", None), Problem::UnknownQuestion);
    assert_eq!(
        refused("sponsorship_now", Some("XX")),
        Problem::UnknownCountry
    );
    assert_eq!(
        refused("sponsorship_now", Some("us")),
        Problem::UnknownCountry
    );
    assert_eq!(refused("sponsorship_now", None), Problem::NeedsCountry);
    assert_eq!(refused("relocate", Some("US")), Problem::NoCountry);
    assert_eq!(refused("gender", Some("DE")), Problem::UnitedStatesOnly);
    assert_eq!(refused("gender", None), Problem::UnitedStatesOnly);
    for question in &QUESTIONS {
        let country = (question.scope != Scope::Anywhere).then_some("US");
        assert!(check_key(question.id, country).is_ok(), "{}", question.id);
    }
}

#[test]
fn each_kind_keeps_its_own_values() {
    assert_eq!(check("relocate", None, &["no"]), Ok(answered(&["no"])));
    assert_eq!(
        problem(check("relocate", None, &["maybe"])),
        Problem::UnknownOption
    );
    assert_eq!(
        problem(check("relocate", None, &["yes", "no"])),
        Problem::OneOnly
    );
    assert_eq!(problem(check("relocate", None, &[])), Problem::Empty);
    assert_eq!(
        problem(check("start_availability", None, &[" \t", ""])),
        Problem::Empty
    );
    assert_eq!(
        check("work_arrangement", None, &["remote", "on_site", "remote"]),
        Ok(answered(&["on_site", "remote"])),
        "in the order of the options"
    );
    assert_eq!(
        check(
            "target_titles",
            None,
            &["  Engineer ", "", "Engineer", "engineer\u{0}"]
        ),
        Ok(answered(&["Engineer", "engineer"]))
    );
    assert_eq!(
        problem(check("start_availability", None, &["May", "June"])),
        Problem::OneOnly
    );
    assert_eq!(
        check_reply(check_key("relocate", None).unwrap(), Reply::Declined {}),
        Ok(Reply::Declined {})
    );
}

#[test]
fn limits_count_characters_and_items() {
    let long = "é".repeat(200);
    assert!(check("start_availability", None, &[long.as_str()]).is_ok());
    let longer = "é".repeat(201);
    assert_eq!(
        problem(check("start_availability", None, &[longer.as_str()])),
        Problem::TooLong(200)
    );
    let item = "é".repeat(101);
    assert_eq!(
        problem(check("target_titles", None, &[item.as_str()])),
        Problem::TooLong(100)
    );
    let items: Vec<String> = (0..51).map(|n| format!("title {n}")).collect();
    let values: Vec<&str> = items.iter().map(String::as_str).collect();
    assert!(check("target_titles", None, &values[..50]).is_ok());
    assert_eq!(
        problem(check("target_titles", None, &values)),
        Problem::TooMany(50)
    );
}

#[test]
fn id_numbers_are_refused_and_pay_is_accepted() {
    let refused = check("pay_expectation", Some("US"), &["SSN 123-45-6789"]).unwrap_err();
    assert_eq!(refused.problem, Problem::IdNumber);
    assert_eq!(
        refused.to_string(),
        "pay_expectation.US: Remove the ID or passport number. AxoFlow does not keep them."
    );
    assert_eq!(
        problem(check("excluded_companies", None, &["passport X1234567"])),
        Problem::IdNumber
    );
    assert!(check("pay_expectation", Some("US"), &["USD 150,000 a year"]).is_ok());
}

#[test]
fn no_question_asks_for_an_id_number() {
    for question in &QUESTIONS {
        for word in ["passport", "visa_number", "social_security", "ssn", "birth"] {
            assert!(!question.id.contains(word), "{}", question.id);
        }
        assert!(!matches!(question.kind, Kind::One([]) | Kind::Many([])));
    }
}

#[test]
fn a_save_names_each_answer_once_and_stays_within_its_limits() {
    let yes = || Some(answered(&["yes"]));
    let twice = vec![
        change("relocate", None, yes()),
        change("relocate", None, None),
    ];
    assert_eq!(check_changes(twice).unwrap_err().problem, Problem::Repeated);
    let countries = vec![
        change("sponsorship_now", Some("US"), yes()),
        change("sponsorship_now", Some("DE"), yes()),
    ];
    assert_eq!(check_changes(countries).unwrap().len(), 2);
    assert_eq!(
        check_changes(vec![]).unwrap_err().to_string(),
        "changes: Send 1 to 200 changes."
    );
    assert_eq!(
        check_changes(vec![change("secret words", None, yes())])
            .unwrap_err()
            .to_string(),
        "question: There is no such question.",
        "the message holds nothing that was sent"
    );
}

#[test]
fn a_twenty_first_country_is_refused_by_name() {
    let codes = &axoflow_pipeline::answers::COUNTRIES[..21];
    let keys: Vec<_> = codes
        .iter()
        .map(|code| check_key("sponsorship_now", Some(code)).unwrap())
        .collect();
    let changes = check_changes(vec![change(
        "sponsorship_now",
        Some(codes[20]),
        Some(Reply::Declined {}),
    )])
    .unwrap();
    let before = &keys[..20];
    assert_eq!(check_countries(&changes, before, before), Ok(()));
    let refused = check_countries(&changes, before, &keys).unwrap_err();
    assert_eq!(
        refused.to_string(),
        format!("sponsorship_now.{}: Use at most 20 countries.", codes[20])
    );
}

#[test]
fn the_country_limit_names_the_change_that_adds_a_country() {
    let codes = &axoflow_pipeline::answers::COUNTRIES[..20];
    // 20 countries are stored: 19 through sponsorship, and the United States through a voluntary question only.
    let mut before: Vec<_> = codes[..19]
        .iter()
        .map(|code| check_key("sponsorship_now", Some(code)).unwrap())
        .collect();
    before.push(check_key("gender", Some("US")).unwrap());
    let changes = check_changes(vec![
        change("sponsorship_now", Some(codes[19]), Some(Reply::Declined {})),
        change("race", Some("US"), Some(Reply::Declined {})),
    ])
    .unwrap();
    let mut after = before.clone();
    after.extend(changes.iter().map(|change| change.key));
    let refused = check_countries(&changes, &before, &after).unwrap_err();
    assert_eq!(
        refused.to_string(),
        format!("sponsorship_now.{}: Use at most 20 countries.", codes[19])
    );
}

/// AC3: a question added to the list fails here until someone decides whether scoring sends it.
#[test]
fn every_question_has_a_decision_on_whether_scoring_sends_it() {
    use axoflow_pipeline::answers::QUESTIONS;
    use axoflow_pipeline::scoring::{NOT_SENT_ANSWERS, SENT_ANSWERS};

    for question in &QUESTIONS {
        let sent = SENT_ANSWERS.contains(&question.id);
        let kept = NOT_SENT_ANSWERS.contains(&question.id);
        assert!(
            sent != kept,
            "{} needs one decision in scoring.rs",
            question.id
        );
    }
    assert_eq!(SENT_ANSWERS.len() + NOT_SENT_ANSWERS.len(), QUESTIONS.len());
}
