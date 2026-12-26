//! Which postings match a candidate (job ingest AC4): every rule keeps and drops as the spec writes it.
#![allow(clippy::unwrap_used, reason = "a test unwraps its setup")]

use axoflow_pipeline::answers::{Key, Reply, check_key};
use axoflow_pipeline::matching::{Judgement, Wanted, wanted, wanted_places};
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::{Job, screen};

const NOW: f64 = 1_800_000_000_000.0;
const DAY: f64 = 86_400_000.0;

type Answers = Vec<(Key, Reply)>;

fn said(question: &str, country: Option<&str>, values: &[&str]) -> (Key, Reply) {
    (
        check_key(question, country).unwrap(),
        Reply::Answered {
            values: values.iter().map(|value| value.to_string()).collect(),
        },
    )
}

fn declined(question: &str, country: Option<&str>) -> (Key, Reply) {
    (check_key(question, country).unwrap(), Reply::Declined {})
}

fn looking(answers: &Answers, details: Option<&Details>) -> Wanted {
    wanted(answers.iter().map(|(key, reply)| (key, reply)), details).unwrap()
}

fn engineer() -> Answers {
    vec![said("target_titles", None, &["Software Engineer"])]
}

fn job(title: &str, location: Option<&str>) -> Job {
    Job {
        title: title.into(),
        company: "paloaltonetworks".into(),
        url: "https://example.com/1".into(),
        location: location.map(Into::into),
        posted_at: Some(NOW - DAY),
        ..Job::default()
    }
}

fn matches(answers: &Answers, job: &Job) -> bool {
    matches!(
        looking(answers, None).judge(job, NOW),
        Judgement::Match { .. }
    )
}

#[test]
fn no_saved_title_means_no_criteria() {
    let none: Answers = vec![said("target_locations", None, &["Remote"])];
    let declined_titles: Answers = vec![declined("target_titles", None)];
    for answers in [none, declined_titles, Vec::new()] {
        assert!(wanted(answers.iter().map(|(k, r)| (k, r)), None).is_none());
    }
}

#[test]
fn a_title_matches_as_whole_words_and_a_star_matches_endings() {
    let answers = engineer();
    assert!(matches(
        &answers,
        &job("Senior Software Engineer, Payments", None)
    ));
    assert!(!matches(
        &answers,
        &job("Software Development Engineer", None)
    ));
    assert!(!matches(
        &answers,
        &job("Software Engineering Manager", None)
    ));
    assert_eq!(
        looking(&answers, None).judge(&job("Designer", None), NOW),
        Judgement::OtherTitle
    );
    let star = vec![said("target_titles", None, &["engineer*"])];
    assert!(matches(&star, &job("Engineering Manager", None)));
}

#[test]
fn excluded_title_words_and_companies_drop_a_posting() {
    let mut answers = engineer();
    answers.push(said("excluded_title_words", None, &["intern"]));
    let found = looking(&answers, None);
    assert_eq!(
        found.judge(&job("Software Engineer Intern", None), NOW),
        Judgement::LeftOutByOther
    );
    assert!(matches(&answers, &job("Software Engineer", None)));

    let mut answers = engineer();
    answers.push(said("excluded_companies", None, &["Palo Alto Networks"]));
    assert_eq!(
        looking(&answers, None).judge(&job("Software Engineer", None), NOW),
        Judgement::LeftOutByOther
    );
    let mut other = engineer();
    other.push(said("excluded_companies", None, &["Palo Alto"]));
    assert!(matches(&other, &job("Software Engineer", None)));
}

#[test]
fn locations_keep_only_the_wanted_words_and_drop_the_excluded() {
    let anywhere = engineer();
    assert!(matches(
        &anywhere,
        &job("Software Engineer", Some("Austin, TX"))
    ));

    let mut answers = engineer();
    answers.push(said("target_locations", None, &["United States", "Remote"]));
    answers.push(said("excluded_locations", None, &["Europe"]));
    let found = looking(&answers, None);
    assert!(matches(&answers, &job("Software Engineer", Some("Remote"))));
    // A saved country covers its states.
    assert!(matches(
        &answers,
        &job("Software Engineer", Some("Austin, TX"))
    ));
    assert_eq!(
        found.judge(&job("Software Engineer", Some("Belgrade")), NOW),
        Judgement::LeftOutByLocation
    );
    assert_eq!(
        found.judge(&job("Software Engineer", Some("Remote, Europe")), NOW),
        Judgement::LeftOutByLocation
    );
    // No location, and a placeholder, say nothing.
    assert!(matches(&answers, &job("Software Engineer", None)));
    assert!(matches(&answers, &job("Software Engineer", Some("N/A"))));
    // Stopped for more than the location: it is not the location rule that left it out.
    let mut old = job("Software Engineer", Some("Belgrade"));
    old.posted_at = Some(NOW - 40.0 * DAY);
    assert_eq!(found.judge(&old, NOW), Judgement::LeftOutByOther);
}

#[test]
fn a_posting_30_days_old_or_older_is_dropped_and_an_undated_one_is_kept() {
    let answers = engineer();
    let mut posting = job("Software Engineer", None);
    posting.posted_at = Some(NOW - 29.0 * DAY);
    assert!(matches(&answers, &posting));
    // Workday's "Posted 30+ Days Ago" reads as exactly 30 days.
    posting.posted_at = Some(NOW - 30.0 * DAY);
    assert!(!matches(&answers, &posting));
    posting.posted_at = None;
    assert!(matches(&answers, &posting));
    posting.posted_at = Some(NOW + DAY);
    assert!(matches(&answers, &posting));
}

#[test]
fn a_refusal_to_sponsor_drops_only_when_every_answered_country_needs_it() {
    let mut posting = job("Software Engineer", None);
    posting.description = Some("We will not sponsor visas for this role.".into());
    let cases: [(Answers, bool); 7] = [
        (vec![], true),
        (vec![said("sponsorship_now", Some("US"), &["yes"])], false),
        (
            vec![said("sponsorship_future", Some("US"), &["yes"])],
            false,
        ),
        (
            vec![
                said("sponsorship_now", Some("US"), &["no"]),
                said("sponsorship_future", Some("US"), &["yes"]),
                said("sponsorship_now", Some("CA"), &["yes"]),
            ],
            false,
        ),
        (
            vec![
                said("sponsorship_now", Some("US"), &["yes"]),
                said("sponsorship_now", Some("CA"), &["no"]),
            ],
            true,
        ),
        (vec![said("sponsorship_now", Some("US"), &["no"])], true),
        (vec![declined("sponsorship_now", Some("US"))], true),
    ];
    for (extra, kept) in cases {
        let mut answers = engineer();
        answers.extend(extra);
        assert_eq!(matches(&answers, &posting), kept, "{answers:?}");
    }
}

#[test]
fn the_reason_names_the_title_and_the_skills_and_skills_drop_nothing() {
    let details = Details {
        skills: ["Rust", "Postgres", "Kafka", "Go", "Java"]
            .iter()
            .map(|skill| skill.to_string())
            .collect(),
        ..Details::default()
    };
    let mut posting = job("Software Engineer", None);
    posting.description = Some("<p>Rust, Postgres, Kafka and Go.</p>".into());
    assert_eq!(
        looking(&engineer(), Some(&details)).judge(&posting, NOW),
        Judgement::Match {
            reason: "matches target role \"Software Engineer\"; posting names 4 of your skills"
                .into()
        }
    );
    posting.description = Some("Cooking.".into());
    assert!(matches!(
        looking(&engineer(), Some(&details)).judge(&posting, NOW),
        Judgement::Match { .. }
    ));
    posting.description = None;
    assert_eq!(
        looking(&engineer(), Some(&details)).judge(&posting, NOW),
        Judgement::Match {
            reason: "matches target role \"Software Engineer\"".into()
        }
    );
    // The screen itself is unchanged by this module.
    assert!(screen(&posting, &Default::default(), &Default::default(), NOW).pass);
}

#[test]
fn saved_places_are_known_with_or_without_a_title() {
    let answers: Answers = vec![
        said("target_locations", None, &["Austin, TX"]),
        said("excluded_locations", None, &["Belgrade"]),
    ];
    let places = wanted_places(answers.iter().map(|(key, reply)| (key, reply)));
    assert_eq!(places.allow, Some(vec!["Austin, TX".to_string()]));
    assert_eq!(places.block, Some(vec!["Belgrade".to_string()]));
}

#[test]
fn a_posting_in_several_places_is_judged_place_by_place() {
    let mut answers = engineer();
    answers.push(said("target_locations", None, &["United States"]));
    assert!(matches(
        &answers,
        &job("Software Engineer", Some("Belgrade · US, CA, Santa Clara"))
    ));
    assert_eq!(
        looking(&answers, None).judge(&job("Software Engineer", Some("Belgrade · IN-Pune")), NOW),
        Judgement::LeftOutByLocation
    );
}
