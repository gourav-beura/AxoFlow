//! The 12 cases from `test/screen.test.ts`, under the same names in snake case, with the same inputs and expectations.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    reason = "the test helper reads a fixture file and unwraps it; a failed read or parse should fail the test"
)]

use std::fs;

use axoflow_pipeline::{
    Criteria, Job, Profile, Rule, Titles, confidence, decide, hard_filter, html_to_text, keyword,
    parse_scout_verdict, prescore, refuses_sponsorship, required_years, screen, screen_except,
    url_key,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Example {
    criteria: Criteria,
    profile: Profile,
}

fn example() -> Example {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/criteria.example.json");
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

fn job() -> Job {
    Job {
        title: "Software Engineer".into(),
        company: "Acme".into(),
        url: "https://example.com/1".into(),
        ..Default::default()
    }
}

/// `Date.parse("2026-12-21")`
const TODAY: f64 = 1_797_811_200_000.0;
/// `Date.parse("2026-06-01")`
const JUNE_FIRST: f64 = 1_780_272_000_000.0;

#[test]
fn keywords_match_whole_words_only_unless_starred() {
    assert!(keyword("AI")("Engineer, AI Platform"));
    assert!(!keyword("AI")("Maintenance Lead"));
    assert!(!keyword("java")("JavaScript Developer"));
    assert!(!keyword("intern")("Internal Tools Engineer"));
    assert!(keyword("engineer*")("Head of Engineering"));
    assert!(keyword(".net")("Senior ASP.NET Developer"));
    assert!(keyword("c++")("C++ Developer"));
}

#[test]
fn escaped_html_becomes_plain_lines() {
    assert_eq!(
        html_to_text("&lt;ul&gt;&lt;li&gt;Node &amp;amp; React&lt;/li&gt;&lt;/ul&gt;"),
        "Node & React"
    );
    assert_eq!(
        html_to_text("latency < 5 ms and > 2"),
        "latency < 5 ms and > 2"
    );
}

#[test]
fn missing_facts_never_rule_a_job_out() {
    let example = example();
    assert_eq!(
        hard_filter(&job(), &example.criteria, &example.profile, 0.0),
        None
    );
}

#[test]
fn title_location_and_age_filters_give_a_reason() {
    let example = example();
    let run = |extra: Job| hard_filter(&extra, &example.criteria, &example.profile, TODAY);
    let with = |change: fn(&mut Job)| {
        let mut posting = job();
        change(&mut posting);
        posting
    };
    assert!(
        run(with(|j| j.title = "Engineering Manager".into()))
            .unwrap()
            .contains("manager")
    );
    assert!(
        run(with(|j| j.title = "Account Executive".into()))
            .unwrap()
            .contains("wanted words")
    );
    assert!(
        run(with(|j| j.location = Some("Bangalore, India".into())))
            .unwrap()
            .contains("blocked")
    );
    assert!(
        run(with(|j| j.location = Some("London".into())))
            .unwrap()
            .contains("allowed list")
    );
    assert_eq!(
        run(with(
            |j| j.location = Some("Remote, United States or India".into())
        )),
        None
    );
    assert_eq!(run(with(|j| j.location = Some("N/A".into()))), None);
    assert!(
        run(with(|j| j.posted_at = Some(JUNE_FIRST)))
            .unwrap()
            .contains("days ago")
    );
}

#[test]
fn sponsorship_refusals_are_recognized_offers_and_questions_are_not() {
    for text in [
        "We are unable to offer visa sponsorship for this role.",
        "We cannot sponsor work visas.",
        "We don\u{2019}t currently sponsor visas.",
        "You must be authorized to work in the US without the need for sponsorship.",
        "Visa sponsorship is not available.",
    ] {
        assert!(refuses_sponsorship(text), "{text}");
    }
    for text in [
        "We offer visa sponsorship.",
        "Will you now or in the future require sponsorship?",
        "If you do not require sponsorship, apply directly.",
    ] {
        assert!(!refuses_sponsorship(text), "{text}");
    }
}

#[test]
fn only_required_years_count() {
    assert_eq!(
        required_years("5+ years of software experience. 2-4 years experience with AWS."),
        Some(5)
    );
    assert_eq!(
        required_years("3 to 5 years of experience building APIs"),
        Some(3)
    );
    assert_eq!(
        required_years(
            "<h3>Requirements</h3><p>2 years experience</p><h3>Nice to have</h3><p>8 years experience in ML</p>"
        ),
        Some(2)
    );
    assert_eq!(required_years("We have been building for 12 years."), None);
}

#[test]
fn one_posting_gets_one_key() {
    assert_eq!(
        url_key("https://jobs.lever.co/acme/abc/apply?lever-source=LinkedIn"),
        "jobs.lever.co/acme/abc"
    );
    assert_eq!(
        url_key("https://boards.greenhouse.io/acme/jobs/1?gh_src=x"),
        url_key("https://job-boards.greenhouse.io/acme/jobs/1"),
    );
    assert_eq!(
        url_key("https://acme.wd5.myworkdayjobs.com/en-US/Careers/job/Austin-TX/Engineer_JR123"),
        url_key("https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Engineer_JR123"),
    );
    assert_ne!(
        url_key("https://acme.com/careers?gh_jid=1"),
        url_key("https://acme.com/careers?gh_jid=2")
    );
}

#[test]
fn pre_score_no_evidence_proceeds_a_clear_mismatch_does_not() {
    let example = example();
    assert!(prescore(&job(), &Criteria::default(), &Profile::default()).proceed);
    let mismatch = Job {
        title: "Account Executive".into(),
        ..job()
    };
    assert!(!prescore(&mismatch, &example.criteria, &example.profile).proceed);
}

#[test]
fn pre_score_pay_alone_never_rejects() {
    let low = Job {
        salary: Some(axoflow_pipeline::Salary {
            max: Some(50_000.0),
            currency: Some("USD".into()),
            ..Default::default()
        }),
        ..job()
    };
    let criteria = Criteria {
        min_salary: Some(axoflow_pipeline::MinSalary {
            amount: 200_000.0,
            currency: "USD".into(),
        }),
        prescore_threshold: Some(5.0),
        ..Default::default()
    };
    let result = prescore(&low, &criteria, &Profile::default());
    assert!(result.proceed);
    assert_eq!(result.reason, "pay alone never rejects");
}

#[test]
fn screen_reports_which_step_decided() {
    let example = example();
    let recruiter = Job {
        title: "Recruiter".into(),
        ..job()
    };
    let result = screen(&recruiter, &example.criteria, &example.profile, TODAY);
    assert_eq!(result.by.as_str(), "filter");
    assert!(screen(&job(), &example.criteria, &example.profile, TODAY).pass);
}

fn verdict_json(score: f64, status: &str, hard_stops: &[&str]) -> String {
    let dimensions: serde_json::Map<String, serde_json::Value> =
        ["cvMatch", "direction", "pay", "culture", "redFlags"]
            .iter()
            .map(|name| {
                (
                    name.to_string(),
                    serde_json::json!({ "status": status, "note": "" }),
                )
            })
            .collect();
    serde_json::json!({ "score": score, "hardStops": hard_stops, "reason": "because", "dimensions": dimensions })
        .to_string()
}

#[test]
fn scout_scores_map_to_actions() {
    let verdict = |score, status, stops: &[&str]| {
        parse_scout_verdict(&verdict_json(score, status, stops)).unwrap()
    };
    assert_eq!(
        decide(&verdict(4.2, "supported", &[]), false)
            .action
            .as_str(),
        "shortlist"
    );
    assert_eq!(
        decide(&verdict(3.4, "supported", &[]), false)
            .action
            .as_str(),
        "ask"
    );
    assert_eq!(
        decide(&verdict(2.9, "supported", &[]), false)
            .action
            .as_str(),
        "skip"
    );
    assert_eq!(
        decide(&verdict(4.8, "unknown", &[]), false).action.as_str(),
        "ask"
    );
    assert_eq!(
        decide(&verdict(4.8, "supported", &["requires clearance"]), false)
            .action
            .as_str(),
        "skip"
    );
    assert_eq!(
        decide(&verdict(2.0, "supported", &[]), true)
            .action
            .as_str(),
        "shortlist"
    );
    assert_eq!(
        confidence(&verdict(4.0, "partial", &[])),
        axoflow_pipeline::Confidence::Medium
    );
}

#[test]
fn a_malformed_verdict_is_refused() {
    let error = parse_scout_verdict(r#"{"score": 9}"#).unwrap_err();
    assert!(
        error.to_string().starts_with("invalid Scout verdict:"),
        "{error}"
    );
    assert!(parse_scout_verdict("Looks great!").is_err());
}

/// One day in epoch milliseconds, as the screen's age rule counts it.
const DAY: f64 = 86_400_000.0;

#[test]
fn each_rule_names_itself_and_an_overruled_rule_does_not_stop_the_job() {
    let example = example();
    let prescore_job = Job {
        title: "Software Engineer".into(),
        company: "Globex".into(),
        description: Some("Pastry chef for a bakery kitchen, baking bread every morning".into()),
        ..job()
    };
    // Above every score the pre-score can reach, so only a signal that counts against the job is left to decide.
    let strict = Criteria {
        prescore_threshold: Some(5.0),
        ..example.criteria.clone()
    };
    let cases = vec![
        (
            Rule::Company,
            Job {
                company: "Acme".into(),
                ..job()
            },
            Criteria {
                exclude_companies: Some(vec!["acme".into()]),
                ..Default::default()
            },
            Profile::default(),
        ),
        (
            Rule::Age,
            Job {
                posted_at: Some(TODAY - 60.0 * DAY),
                ..job()
            },
            Criteria {
                max_age_days: Some(30.0),
                ..Default::default()
            },
            Profile::default(),
        ),
        (
            Rule::Sponsorship,
            Job {
                description: Some("We will not sponsor visas.".into()),
                ..job()
            },
            Criteria::default(),
            Profile {
                needs_sponsorship: Some(true),
                ..Default::default()
            },
        ),
        (
            Rule::Title,
            Job {
                title: "Sales Manager".into(),
                ..job()
            },
            Criteria {
                titles: Some(Titles {
                    exclude: Some(vec!["manager".into()]),
                    ..Default::default()
                }),
                ..Default::default()
            },
            Profile::default(),
        ),
        (
            Rule::Experience,
            Job {
                description: Some("5+ years of experience building APIs".into()),
                ..job()
            },
            Criteria {
                max_required_years: Some(3.0),
                ..Default::default()
            },
            Profile::default(),
        ),
        (
            Rule::PreScore,
            prescore_job,
            strict,
            example.profile.clone(),
        ),
    ];
    for (rule, posting, criteria, profile) in cases {
        let stopped = screen(&posting, &criteria, &profile, TODAY);
        assert_eq!(stopped.rule, Some(rule), "{rule:?} names itself");
        assert!(!stopped.pass, "{rule:?} stops the job");
        let left_out = screen_except(&posting, &criteria, &profile, TODAY, &[rule]);
        assert_ne!(
            left_out.rule,
            Some(rule),
            "{rule:?} is left out when overruled"
        );
    }
}
