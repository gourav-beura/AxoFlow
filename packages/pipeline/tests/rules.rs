//! Results that were taken from the TypeScript, and the edge cases from the spec.
//! Each table row in AC5 has an assertion here, and the cases marked (test) in the spec are covered.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    reason = "the test helper reads a fixture file and unwraps it; a failed read or parse should fail the test"
)]

use std::fs;

use axoflow_pipeline::{
    Criteria, Job, MinSalary, Profile, Salary, decide, hard_filter, html_to_text, keyword,
    parse_scout_verdict, prescore, required_years, screen, url_key,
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

fn verdict(score: f64, status: &str, hard_stops: &[&str], reason: &str) -> String {
    let dimensions: serde_json::Map<String, serde_json::Value> =
        ["cvMatch", "direction", "pay", "culture", "redFlags"]
            .iter()
            .map(|name| (name.to_string(), serde_json::json!({ "status": status })))
            .collect();
    serde_json::json!({ "score": score, "hardStops": hard_stops, "reason": reason, "dimensions": dimensions })
        .to_string()
}

// AC5: prescore, hard_filter, url_key, decide

#[test]
fn ac5_prescore_job_as_is() {
    let example = example();
    let result = prescore(&job(), &example.criteria, &example.profile);
    assert_eq!(result.score, 4.35);
    assert!(result.proceed);
    assert_eq!(result.reason, "score meets the threshold");
}

#[test]
fn ac5_prescore_account_executive_is_rejected() {
    let example = example();
    let posting = Job {
        title: "Account Executive".into(),
        ..job()
    };
    let result = prescore(&posting, &example.criteria, &example.profile);
    assert_eq!(result.score, 2.95);
    assert!(!result.proceed);
    assert_eq!(result.reason, "title matches no target role");
}

#[test]
fn ac5_prescore_nurse_with_nothing_description_is_rejected() {
    let example = example();
    let posting = Job {
        title: "Nurse".into(),
        description: Some("nothing".into()),
        ..job()
    };
    let result = prescore(&posting, &example.criteria, &example.profile);
    assert_eq!(result.score, 1.9);
    assert!(!result.proceed);
    assert_eq!(result.reason, "title matches no target role");
}

#[test]
fn ac5_prescore_top_of_pay_note() {
    let example = example();
    let posting = Job {
        salary: Some(Salary {
            max: Some(120_000.0),
            currency: Some("USD".into()),
            ..Default::default()
        }),
        ..job()
    };
    let result = prescore(&posting, &example.criteria, &example.profile);
    assert_eq!(result.score, 4.15);
    assert_eq!(
        result.signals.pay.note,
        "top of pay range is 120000 USD, your floor is 130000"
    );
}

#[test]
fn ac5_hard_filter_max_age_boundary() {
    let criteria = Criteria {
        max_age_days: Some(1.0),
        ..Default::default()
    };
    let posted = Job {
        posted_at: Some(1.0),
        ..job()
    };
    assert_eq!(
        hard_filter(&posted, &criteria, &Profile::default(), 86_400_001.0),
        None
    );
    let reason = hard_filter(&posted, &criteria, &Profile::default(), 86_400_002.0);
    assert_eq!(reason.as_deref(), Some("posted more than 1 days ago"));
}

#[test]
fn ac5_hard_filter_required_years_limit() {
    let criteria = Criteria {
        max_required_years: Some(0.0),
        ..Default::default()
    };
    let posting = Job {
        description: Some("1 year experience".into()),
        ..job()
    };
    assert_eq!(
        hard_filter(&posting, &criteria, &Profile::default(), 0.0).as_deref(),
        Some("requires 1+ years")
    );
}

#[test]
fn ac5_hard_filter_excluded_company_is_trimmed_and_folded() {
    let criteria = Criteria {
        exclude_companies: Some(vec![" ACMÉ ".into()]),
        ..Default::default()
    };
    assert_eq!(
        hard_filter(&job(), &criteria, &Profile::default(), 0.0).as_deref(),
        Some("excluded company")
    );
    let accented = Job {
        company: " ACMÉ ".into(),
        ..job()
    };
    assert_eq!(
        hard_filter(&accented, &criteria, &Profile::default(), 0.0).as_deref(),
        Some("excluded company")
    );
}

#[test]
fn ac5_url_keys() {
    assert_eq!(
        url_key("https://WWW.Acme.com/jobs/1/?utm_source=a&b=2&a=1#x"),
        "acme.com/jobs/1?a=1&b=2"
    );
    assert_eq!(url_key("https://acme.com/j?ref=1"), "acme.com/j?ref=1");
    assert_eq!(
        url_key("https://jobs.lever.co/acme/1?ref=1&source=2"),
        "jobs.lever.co/acme/1"
    );
    assert_eq!(
        url_key("https://acme.com/j?q=a%20b%26c"),
        "acme.com/j?q=a b&c"
    );
    assert_eq!(url_key(" not a url "), "not a url");
}

#[test]
fn ac5_decide_borderline_and_sent_by_user() {
    let borderline = parse_scout_verdict(&verdict(3.4, "supported", &[], "because")).unwrap();
    let decision = decide(&borderline, false);
    assert_eq!(decision.action.as_str(), "ask");
    assert_eq!(decision.reason, "borderline at 3.4: because");

    let stops = parse_scout_verdict(&verdict(3.4, "supported", &["a", "b"], "because")).unwrap();
    let decision = decide(&stops, true);
    assert_eq!(decision.action.as_str(), "ask");
    assert_eq!(decision.reason, "a; b");
}

// AC6: a bad Scout reply is an error

#[test]
fn ac6_bad_replies_are_errors_not_panics() {
    let bad = [
        "not json at all",
        "null",
        "[]",
        r#"{"score": 0, "hardStops": [], "reason": "x", "dimensions": {}}"#,
        r#"{"score": 5.5, "hardStops": [], "reason": "x", "dimensions": {}}"#,
        r#"{"score": "4", "hardStops": [], "reason": "x", "dimensions": {}}"#,
        r#"{"score": 4, "hardStops": [], "reason": "x", "dimensions": {"cvMatch": {"status": "supported"}}}"#,
        r#"{"score": 4, "hardStops": [1], "reason": "x", "dimensions": {}}"#,
        r#"{"score": 4, "hardStops": [], "reason": "   ", "dimensions": {}}"#,
    ];
    for reply in bad {
        let error = parse_scout_verdict(reply).expect_err(reply);
        if reply.starts_with('{') {
            assert!(
                error.to_string().starts_with("invalid Scout verdict: "),
                "{error}"
            );
        }
    }
}

#[test]
fn ac6_message_names_the_problem() {
    let error = parse_scout_verdict(r#"{"score": 9}"#).unwrap_err();
    assert_eq!(
        error.to_string(),
        "invalid Scout verdict: score must be 1 to 5"
    );
    let error =
        parse_scout_verdict(r#"{"score": 4, "hardStops": [], "reason": "x", "dimensions": {}}"#)
            .unwrap_err();
    assert_eq!(
        error.to_string(),
        "invalid Scout verdict: cvMatch needs a status"
    );
}

/// A note that is not a string or null is untrusted model output: an error, never a panic.
#[test]
fn ac6_bad_dimension_note_is_an_error_not_a_panic() {
    for note in [
        serde_json::json!(5),
        serde_json::json!(true),
        serde_json::json!(["x"]),
        serde_json::json!({"a": 1}),
    ] {
        let reply = serde_json::json!({
            "score": 4.0, "hardStops": [], "reason": "fits",
            "dimensions": {
                "cvMatch": {"status": "supported", "note": note},
                "direction": {"status": "supported"}, "pay": {"status": "supported"},
                "culture": {"status": "supported"}, "redFlags": {"status": "supported"}
            }
        })
        .to_string();
        let error = parse_scout_verdict(&reply).expect_err(&reply);
        assert!(
            error
                .to_string()
                .starts_with("invalid Scout verdict: cvMatch"),
            "{error}"
        );
    }
    let null_note = r#"{"score": 4.0, "hardStops": [], "reason": "fits", "dimensions": {
        "cvMatch": {"status": "supported", "note": null}, "direction": {"status": "supported"},
        "pay": {"status": "supported"}, "culture": {"status": "supported"}, "redFlags": {"status": "supported"}}}"#;
    assert!(parse_scout_verdict(null_note).is_ok());
}

#[test]
fn ac6_dimension_without_note_and_extra_fields_are_accepted() {
    let reply = r#"{"score": 4.2, "hardStops": [], "reason": "fits", "extra": 1, "dimensions": {
        "cvMatch": {"status": "supported"}, "direction": {"status": "supported", "note": "x", "more": true},
        "pay": {"status": "partial"}, "culture": {"status": "unknown"}, "redFlags": {"status": "supported"}}}"#;
    let verdict = parse_scout_verdict(reply).unwrap();
    assert_eq!(verdict.score, 4.2);
    assert_eq!(verdict.reason, "fits");
}

/// Each check in `parse_scout_verdict` on its own: every case breaks one field of an otherwise valid
/// reply, so deleting a check fails its own case rather than only the list above.
#[test]
fn ac6_each_check_rejects_its_own_bad_field() {
    let valid: serde_json::Value =
        serde_json::from_str(&verdict(4.0, "supported", &[], "fits")).unwrap();
    let break_field = |key: &str, value: serde_json::Value| {
        let mut reply = valid.clone();
        reply[key] = value;
        reply.to_string()
    };
    let cases = [
        (
            break_field("score", serde_json::json!("4")),
            "score must be 1 to 5",
        ),
        (
            break_field("score", serde_json::json!(0.0)),
            "score must be 1 to 5",
        ),
        (
            break_field("score", serde_json::json!(0.5)),
            "score must be 1 to 5",
        ),
        (
            break_field("score", serde_json::json!(5.5)),
            "score must be 1 to 5",
        ),
        (
            break_field("hardStops", serde_json::json!([1])),
            "hardStops must be a list of strings",
        ),
        (
            break_field("hardStops", serde_json::json!(null)),
            "hardStops must be a list of strings",
        ),
        (
            break_field("hardStops", serde_json::json!("a")),
            "hardStops must be a list of strings",
        ),
        (
            break_field("reason", serde_json::json!("   ")),
            "reason is required",
        ),
        (
            break_field("reason", serde_json::json!("\u{feff}")),
            "reason is required",
        ),
        (
            break_field("reason", serde_json::json!(null)),
            "reason is required",
        ),
    ];
    for (reply, message) in cases {
        let error = parse_scout_verdict(&reply).expect_err(&reply);
        assert_eq!(
            error.to_string(),
            format!("invalid Scout verdict: {message}"),
            "{reply}"
        );
    }
    for score in [1.0, 5.0] {
        assert!(parse_scout_verdict(&break_field("score", serde_json::json!(score))).is_ok());
    }
}

/// Valid JSON that is not an object is still an error with the prefix, as is text that is not JSON.
#[test]
fn ac6_non_object_json_gets_the_same_prefix() {
    for reply in ["null", "[]", "not json at all"] {
        let error = parse_scout_verdict(reply).expect_err(reply);
        assert!(
            error.to_string().starts_with("invalid Scout verdict: "),
            "{error}"
        );
    }
}

#[test]
fn ac6_dimension_note_is_kept() {
    let reply = r#"{"score": 4, "hardStops": [], "reason": "fits", "dimensions": {
        "cvMatch": {"status": "supported", "note": "5 years of Rust"}, "direction": {"status": "supported"},
        "pay": {"status": "partial"}, "culture": {"status": "unknown"}, "redFlags": {"status": "supported"}}}"#;
    let verdict = parse_scout_verdict(reply).unwrap();
    assert_eq!(
        verdict.dimensions.cv_match.note.as_deref(),
        Some("5 years of Rust")
    );
    assert_eq!(verdict.dimensions.direction.note, None);
}

// Edge cases from the spec

#[test]
fn edge_byte_order_mark_counts_as_space_like_javascript() {
    let profile = example().profile;
    let allow: Criteria =
        serde_json::from_value(serde_json::json!({ "locations": { "allow": ["remote"] } }))
            .unwrap();
    let blank_location = Job {
        location: Some("\u{feff}".into()),
        ..job()
    };
    assert_eq!(hard_filter(&blank_location, &allow, &profile, 0.0), None);

    let exclude: Criteria =
        serde_json::from_value(serde_json::json!({ "excludeCompanies": ["Acme"] })).unwrap();
    let company = Job {
        company: "Acme\u{feff}".into(),
        ..job()
    };
    assert_eq!(
        hard_filter(&company, &exclude, &profile, 0.0).as_deref(),
        Some("excluded company")
    );
    assert_eq!(
        url_key("\u{feff}https://acme.com/j?ref=1"),
        "acme.com/j?ref=1"
    );
}

#[test]
fn edge_keyword_finds_a_later_match_when_the_first_is_inside_a_word() {
    assert!(keyword("ai")("maintain AI"));
}

#[test]
fn edge_unicode_digits_and_boundaries_keep_the_ascii_meaning() {
    assert_eq!(required_years("5 yearsé experience"), Some(5));
    assert_eq!(required_years("٥ years experience"), None);
}

#[test]
fn edge_bad_entities_stay_as_written_without_a_panic() {
    let input = "&bogus; &#x110000; &#99999999999999999999;";
    assert_eq!(html_to_text(input), input);
    assert_eq!(html_to_text("&#xD800;"), "&#xD800;");
    assert_eq!(html_to_text("&#65; &amp; &#x42;"), "A & B");
}

#[test]
fn edge_empty_and_lone_star_terms_match_nothing_and_accents_fold() {
    assert!(!keyword("")("anything"));
    assert!(!keyword("*")("anything"));
    assert!(keyword("cafe")("Café"));
}

#[test]
fn edge_zero_age_limit_is_off_and_zero_years_is_a_real_limit() {
    let criteria = Criteria {
        max_age_days: Some(0.0),
        ..Default::default()
    };
    let old = Job {
        posted_at: Some(1.0),
        ..job()
    };
    assert_eq!(
        hard_filter(&old, &criteria, &Profile::default(), 1e15),
        None
    );
    let zero_years = Criteria {
        max_required_years: Some(0.0),
        ..Default::default()
    };
    let posting = Job {
        description: Some("We want no experience: 0 years experience".into()),
        ..job()
    };
    assert_eq!(
        hard_filter(&posting, &zero_years, &Profile::default(), 0.0),
        None
    );
}

#[test]
fn edge_zero_pay_and_zero_floor_are_not_comparable() {
    let example = example();
    let zero_pay = Job {
        salary: Some(Salary {
            max: Some(0.0),
            currency: Some("USD".into()),
            ..Default::default()
        }),
        ..job()
    };
    assert_eq!(
        prescore(&zero_pay, &example.criteria, &example.profile)
            .signals
            .pay
            .note,
        "pay not comparable"
    );
    let zero_floor = Criteria {
        min_salary: Some(MinSalary {
            amount: 0.0,
            currency: "USD".into(),
        }),
        ..example.criteria.clone()
    };
    let posting = Job {
        salary: Some(Salary {
            max: Some(120_000.0),
            currency: Some("USD".into()),
            ..Default::default()
        }),
        ..job()
    };
    assert_eq!(
        prescore(&posting, &zero_floor, &example.profile)
            .signals
            .pay
            .note,
        "pay not comparable"
    );
}

#[test]
fn edge_pay_currency_must_match() {
    let example = example();
    let other = Job {
        salary: Some(Salary {
            max: Some(120_000.0),
            currency: Some("EUR".into()),
            ..Default::default()
        }),
        ..job()
    };
    assert_eq!(
        prescore(&other, &example.criteria, &example.profile)
            .signals
            .pay
            .note,
        "pay not comparable"
    );
}

#[test]
fn edge_years_above_25_are_ignored() {
    assert_eq!(required_years("30 years experience"), None);
}

#[test]
fn edge_ties_keep_title_before_skills() {
    let criteria = Criteria {
        titles: Some(axoflow_pipeline::Titles {
            targets: Some(vec!["zzz".into()]),
            ..Default::default()
        }),
        ..Default::default()
    };
    let profile = Profile {
        skills: Some(vec!["qqq".into()]),
        ..Default::default()
    };
    let posting = Job {
        description: Some("nothing".into()),
        ..job()
    };
    let result = prescore(&posting, &criteria, &profile);
    assert!(!result.proceed);
    assert_eq!(result.reason, "title matches no target role");
}

#[test]
fn edge_null_and_absent_fields_count_as_not_stated() {
    let criteria: Criteria =
        serde_json::from_str(r#"{"maxRequiredYears": null, "maxAgeDays": null, "unknown": 1}"#)
            .unwrap();
    let posting = Job {
        description: Some("7 years experience".into()),
        posted_at: Some(1.0),
        ..job()
    };
    assert_eq!(
        hard_filter(&posting, &criteria, &Profile::default(), 1e15),
        None
    );
    let posting: Job = serde_json::from_str(
        r#"{"title":"x","company":"y","url":"z","location":null,"postedAt":null}"#,
    )
    .unwrap();
    assert_eq!(
        hard_filter(&posting, &Criteria::default(), &Profile::default(), 0.0),
        None
    );
}

#[test]
fn edge_hostile_text_does_not_panic() {
    let example = example();
    let hostile = Job {
        title: "\u{0}\u{202e}Engineer<<<&&;;".into(),
        company: "é\u{301}".into(),
        url: "\u{1F4A9}://[:::".into(),
        location: Some("\u{0}".into()),
        description: Some("<<<&#xD800;&#x0;&&&  ...\u{1F4A9} 5 years experience;.year".into()),
        ..Default::default()
    };
    let _ = screen(&hostile, &example.criteria, &example.profile, 0.0);
    let _ = url_key(&hostile.url);
    let _ = url_key("");
    let _ = html_to_text("");
    assert!(keyword("é")("é"));
}

// The pre-score threshold rounds as Math.round did, without f64::floor (the library has no standard library).

#[test]
fn edge_fractional_threshold_rounds_down_as_before() {
    let example = example();
    let mut criteria = example.criteria.clone();
    // 4.352 * 100 + 0.5 = 435.7, which rounds down to 435: the job's 4.35 meets it.
    criteria.prescore_threshold = Some(4.352);
    let result = prescore(&job(), &criteria, &example.profile);
    assert_eq!(result.score, 4.35);
    assert_eq!(result.reason, "score meets the threshold");
    // 4.363 * 100 + 0.5 = 436.8, which rounds down to 436: the job's 435 does not meet it.
    criteria.prescore_threshold = Some(4.363);
    let result = prescore(&job(), &criteria, &example.profile);
    assert_ne!(result.reason, "score meets the threshold");
}

#[test]
fn edge_negative_threshold_never_rejects_on_its_own() {
    let example = example();
    let mut criteria = example.criteria.clone();
    // A negative threshold is always met, since a score is never below zero. The step down itself is proven on
    // floor_to_i64 in src/screen/prescore.rs, where -100.2 becomes -101.
    criteria.prescore_threshold = Some(-1.007);
    let result = prescore(&job(), &criteria, &example.profile);
    assert_eq!(result.reason, "score meets the threshold");
}

#[test]
fn edge_very_large_negative_threshold_does_not_overflow() {
    let example = example();
    let mut criteria = example.criteria.clone();
    // Rounds down past the lowest i64, where a plain subtraction would overflow and panic.
    criteria.prescore_threshold = Some(-1e300);
    let result = prescore(&job(), &criteria, &example.profile);
    assert_eq!(result.reason, "score meets the threshold");
}

#[test]
fn edge_very_large_positive_threshold_does_not_meet() {
    let example = example();
    let mut criteria = example.criteria.clone();
    criteria.prescore_threshold = Some(1e300);
    let result = prescore(&job(), &criteria, &example.profile);
    assert_ne!(result.reason, "score meets the threshold");
}
