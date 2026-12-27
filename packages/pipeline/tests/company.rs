//! Readable company names (docs/adr/0064-readable-company-names.md, AC1, AC3, AC5 and AC7).
#![allow(clippy::unwrap_used, reason = "a test unwraps its setup")]

use axoflow_pipeline::company::{sent_name, shown, tidy};
use axoflow_pipeline::{Criteria, Job, Profile, hard_filter};

#[test]
fn a_web_name_is_tidied_and_the_other_characters_are_left_alone() {
    assert_eq!(tidy("abby-care").as_deref(), Some("Abby Care"));
    assert_eq!(
        tidy("forward financing").as_deref(),
        Some("Forward Financing")
    );
    assert_eq!(
        tidy("adaptivesecurity").as_deref(),
        Some("Adaptivesecurity")
    );
    assert_eq!(tidy("arlyn-ai").as_deref(), Some("Arlyn AI"));
    assert_eq!(tidy("mistral.ai").as_deref(), Some("Mistral.ai"));
    assert_eq!(tidy("acme_--_labs-").as_deref(), Some("Acme Labs"));
}

#[test]
fn a_name_with_nothing_left_to_tidy_gives_none() {
    assert_eq!(tidy(""), None);
    assert_eq!(tidy(" - _ "), None);
}

#[test]
fn a_sent_name_is_cleaned_and_a_blank_or_long_one_is_none() {
    assert_eq!(
        sent_name("  Adaptive\u{0}  Security\t\n").as_deref(),
        Some("Adaptive Security")
    );
    assert_eq!(sent_name(" \u{feff}  "), None);
    assert_eq!(
        sent_name(&"a".repeat(200)).map(|name| name.len()),
        Some(200)
    );
    assert_eq!(sent_name(&"a".repeat(201)), None);
}

#[test]
fn a_pulled_job_shows_the_sent_name_then_the_tidied_web_name() {
    assert_eq!(
        shown(Some("Adaptive Security"), "adaptivesecurity", true),
        "Adaptive Security"
    );
    assert_eq!(shown(None, "abby-care", true), "Abby Care");
    assert_eq!(
        shown(None, " - ", true),
        " - ",
        "nothing to tidy: the stored name"
    );
}

#[test]
fn a_job_added_by_hand_shows_its_name_exactly() {
    assert_eq!(shown(None, "eBay", false), "eBay");
    assert_eq!(shown(Some("Other"), "abby-care", false), "abby-care");
}

#[test]
fn an_excluded_company_is_left_out_by_either_of_its_names() {
    let excluded = |name: &str| Criteria {
        exclude_companies: Some(vec![name.into()]),
        ..Criteria::default()
    };
    let job = Job {
        title: "Engineer".into(),
        company: "adaptivesecurity".into(),
        company_name: Some("Adaptive Security".into()),
        url: "https://example.test/1".into(),
        ..Job::default()
    };
    let profile = Profile::default();
    assert!(hard_filter(&job, &excluded("Adaptive Security"), &profile, 0.0).is_some());
    assert!(hard_filter(&job, &excluded("adaptivesecurity"), &profile, 0.0).is_some());

    let acme = Job {
        company: "acmeinc".into(),
        company_name: Some("Acme".into()),
        ..job
    };
    assert!(hard_filter(&acme, &excluded("Acme"), &profile, 0.0).is_some());
    assert!(hard_filter(&acme, &excluded("acmeinc"), &profile, 0.0).is_some());
    assert!(hard_filter(&acme, &excluded("Globex"), &profile, 0.0).is_none());
}
