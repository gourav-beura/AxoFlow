//! Readable company names (docs/adr/0064-readable-company-names.md, AC1, AC3, AC5 and AC7).
#![allow(clippy::unwrap_used, reason = "a test unwraps its setup")]

use axoflow_pipeline::company::{sent_name, shown, tidy};
use axoflow_pipeline::letter::{Sentence, code_findings};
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

#[test]
fn a_control_character_inside_a_word_is_dropped_and_does_not_split_it() {
    // docs/adr/0064-readable-company-names.md: control characters are removed, white space is a break.
    assert_eq!(sent_name("Ada\u{1}ptive").as_deref(), Some("Adaptive"));
    assert_eq!(sent_name("Ada\tptive").as_deref(), Some("Ada ptive"));
}

#[test]
fn a_sent_name_that_holds_a_link_an_address_a_phone_or_a_placeholder_is_not_used() {
    // A name the letter would stop, or a link the letter's check would not see in its greeting, is not kept: the
    // shown name is the tidied web name then.
    for name in [
        "Acme evil.example",
        "Acme https://evil.example",
        "ops@acme.example",
        "Acme [Company]",
        "Acme {role}",
        "Acme +1 (555) 123-4567",
    ] {
        assert_eq!(sent_name(name), None, "{name:?}");
    }
    assert_eq!(
        shown(sent_name("Acme evil.example").as_deref(), "acme", true),
        "Acme"
    );
    // The letter's link check takes the shown name, so a host the feed's name held cannot pass it.
    let sentence = Sentence {
        text: "Our team at evil.example is hiring.".into(),
        ..Sentence::default()
    };
    let named = shown(sent_name("Acme evil.example").as_deref(), "acme", true);
    assert!(
        code_findings(&[sentence], &[], "", Some(&named))
            .iter()
            .any(|finding| finding.contains("link")),
    );
}

#[test]
fn a_sent_name_that_holds_a_character_that_does_not_show_is_not_used() {
    // Bidirectional overrides, zero-width characters and other format characters are not drawn, so a name holding
    // one is not used, and a name made of them alone is no name.
    assert_eq!(sent_name("Acme\u{202e}Labs"), None);
    assert_eq!(sent_name("\u{200b}\u{200b}"), None);
    assert_eq!(sent_name("Acme\u{200d}Labs"), None);
    assert_eq!(
        shown(sent_name("\u{200b}").as_deref(), "acme-labs", true),
        "Acme Labs"
    );
}

#[test]
fn a_dotted_brand_the_board_sent_is_kept_as_its_name() {
    // A brand written like a domain is a name, not a link: the board sent it, and the letter shows it.
    for name in [
        "monday.com",
        "Booking.com",
        "Apollo.io",
        "Character.AI",
        "C3.ai",
        "Mistral.ai",
        "Scale.ai",
    ] {
        assert_eq!(sent_name(name).as_deref(), Some(name), "{name:?}");
    }
    assert_eq!(
        shown(sent_name("monday.com").as_deref(), "mondaycom", true),
        "monday.com",
        "the job shows the board's name, not the tidied web name"
    );
}

#[test]
fn an_excluded_dotted_brand_leaves_out_a_job_whose_web_name_differs() {
    // AC7: board `apolloinc`, sent "Apollo.io", excluded "Apollo.io" (and the board name, which also works).
    let job = Job {
        title: "Engineer".into(),
        company: "apolloinc".into(),
        company_name: sent_name("Apollo.io"),
        url: "https://example.test/apollo".into(),
        ..Job::default()
    };
    let profile = Profile::default();
    let excluded = |name: &str| Criteria {
        exclude_companies: Some(vec![name.into()]),
        ..Criteria::default()
    };
    assert!(hard_filter(&job, &excluded("Apollo.io"), &profile, 0.0).is_some());
    assert!(hard_filter(&job, &excluded("apolloinc"), &profile, 0.0).is_some());
    assert!(hard_filter(&job, &excluded("Globex"), &profile, 0.0).is_none());
}

#[test]
fn a_single_word_that_is_a_link_or_has_a_path_is_still_refused() {
    // A brand is a host with no path; a host with a path, a scheme or `www.` is a link.
    for name in [
        "evil.example/login",
        "https://evil.example",
        "www.evil.example",
        "ops@acme.example",
    ] {
        assert_eq!(sent_name(name), None, "{name:?}");
    }
}

#[test]
fn a_very_long_name_is_refused_without_reading_it_all() {
    let long = format!("Acme {}", "1.2.3 ".repeat(200_000));
    assert_eq!(sent_name(&long), None);
    assert_eq!(sent_name(&" ".repeat(1_000_000)), None);
}
