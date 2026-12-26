//! The rules of a cover letter: the code checks (AC5), the Reviewer's answer (AC6, AC13), the cost ceiling and where a
//! job stands with writing (AC14). Every person and posting is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::disallowed_methods,
    clippy::indexing_slicing,
    reason = "a test builds its fixture and unwraps it; a failed build should fail the test"
)]

use axoflow_pipeline::letter::{
    Blocker, DAILY_WRITING_LIMIT_NANO, Judged, MAX_FINDING_CHARS, MAX_FINDINGS, Sentence,
    WritingFacts, WritingState, code_findings, cut_findings, greeting, place_of, review_findings,
    writing_ceiling, writing_state,
};
use axoflow_pipeline::scoring::{SentExperience, SentProfile};
use axoflow_pipeline::stage::Stage;

const PROFILE: [&str; 3] = [
    "Served 1,250,000 users on Postgres",
    "Led a team of 4 engineers",
    "Rust",
];
const POSTING: &str = r#"{"title":"Engineer","company":"Acme","salary":{"min":85000.0},"description":"We run 40 services."}"#;

fn sentence(text: &str, evidence: &[&str]) -> Sentence {
    Sentence {
        text: text.to_string(),
        evidence: evidence.iter().map(|e| (*e).to_string()).collect(),
        starts_paragraph: false,
    }
}

#[test]
fn a_letter_with_true_phrases_and_numbers_passes_the_code_checks() {
    let letter = [
        sentence(
            "I served 1,250,000 users on Postgres.",
            &["served  1,250,000 users"],
        ),
        sentence("I led 4 engineers.", &["team of 4 engineers"]),
        sentence("You run 40 services and pay from 85,000.", &[]),
    ];
    assert!(code_findings(&letter, &PROFILE, POSTING, Some("Acme")).is_empty());
}

#[test]
fn each_fault_is_named() {
    let cases = [
        (
            sentence("I know Go.", &["Kubernetes operator"]),
            "word for word",
        ),
        (sentence("I served 9 teams.", &["Rust"]), "the number 9"),
        (
            sentence("Write to me at ada@example.com.", &[]),
            "link, email address or phone number",
        ),
        (
            sentence("Call +1 (512) 555-0142 today.", &[]),
            "link, email address or phone number",
        ),
        (
            sentence("Call 555-0142.", &["Rust"]),
            "link, email address or phone number",
        ),
        (
            sentence("See www.example.org for more.", &[]),
            "link, email address or phone number",
        ),
        (sentence("I admire [Company].", &[]), "placeholder"),
        (sentence("I am [removed].", &[]), "placeholder"),
    ];
    for (bad, expected) in cases {
        let found = code_findings(std::slice::from_ref(&bad), &PROFILE, POSTING, Some("Acme"));
        assert!(
            found.iter().any(|finding| finding.contains(expected)),
            "{}: {found:?}",
            bad.text
        );
    }
    assert!(
        code_findings(&[], &PROFILE, POSTING, Some("Acme"))[0].contains("no sentences"),
        "an empty letter"
    );
    let long = [sentence(&"word ".repeat(351), &[])];
    assert!(code_findings(&long, &PROFILE, POSTING, Some("Acme"))[0].contains("at most 350"));
    let fine = [sentence(&"word ".repeat(350), &[])];
    assert!(code_findings(&fine, &PROFILE, POSTING, Some("Acme")).is_empty());
}

#[test]
fn links_phones_and_hidden_characters_a_posting_can_steer_in_are_findings() {
    let posting = r#"{"description":"Write to apply-now.io or call 512–555–0142."}"#;
    let link = "link, email address or phone number";
    let hidden = "a character you cannot see";
    let cases = [
        ("Apply at apply-now.io today.", link),
        ("See careers.example.net for more.", link),
        ("Call 512\u{2013}555\u{2013}0142 today.", link),
        ("Call 512/555/0142 today.", link),
        ("Call 512\u{a0}555\u{a0}0142 today.", link),
        ("Visit evil\u{200b}.com now.", hidden),
        ("I use \u{202e}tsuR.", hidden),
        ("I use\u{0007} Rust.", hidden),
    ];
    for (text, expected) in cases {
        let found = code_findings(&[sentence(text, &[])], &PROFILE, posting, Some("Acme"));
        assert!(
            found.iter().any(|finding| finding.contains(expected)),
            "{text:?}: {found:?}"
        );
    }
}

#[test]
fn any_character_that_does_not_show_is_a_finding_and_does_not_split_an_address() {
    let link = "link, email address or phone number";
    // Variation selectors, fillers, format and private use characters, and the blank Braille pattern.
    for mark in [
        '\u{fe00}',
        '\u{fe0f}',
        '\u{e0100}',
        '\u{e01ef}',
        '\u{180b}',
        '\u{180d}',
        '\u{180f}',
        '\u{2064}',
        '\u{fff9}',
        '\u{1d173}',
        '\u{e000}',
        '\u{2800}',
    ] {
        let text = format!("Visit evil{mark}.com now.");
        let found = code_findings(&[sentence(&text, &[])], &PROFILE, POSTING, None);
        for expected in ["a character you cannot see", link] {
            assert!(
                found.iter().any(|finding| finding.contains(expected)),
                "{text:?}: {found:?}"
            );
        }
    }
}

#[test]
fn a_host_with_any_ending_is_a_link() {
    for text in [
        "Apply at careers.evil.com.au today.",
        "See evil.us today.",
        "See evil.fr today.",
        "See evil.nl today.",
        "See evil.cloud today.",
        "See evil.link today.",
        "See evil.work today.",
        "See evil.museum today.",
        "See evil.xn--p1ai today.",
        "See b.sc.evil.example today.",
        "See monday.com/apply today.",
        "See Monday.com?ref=1 today.",
        "See socket.io/docs today.",
        "See ASP.NET/Apply/Now today.",
        "See Socket.IO/Apply?id=1 today.",
        "See evil.zz/C today.",
    ] {
        let found = code_findings(
            &[sentence(text, &[])],
            &PROFILE,
            POSTING,
            Some("Monday.com Ltd"),
        );
        assert!(
            found
                .iter()
                .any(|finding| finding.contains("link, email address or phone number")),
            "{text}: {found:?}"
        );
    }
}

#[test]
fn ordinary_resume_wording_is_not_a_link() {
    for text in [
        "I hold a B.Sc/M.Sc in computing.",
        "I hold a B.Sc. and an M.Sc., then a Ph.D.",
        "I hold a B.Eng, an M.Tech and a B.Com.",
        "I have written ASP.NET/C# services.",
        "I have used Socket.IO/WebSockets.",
        "I know Node.js and Node.js/React, e.g., for U.S. teams, i.e. remote ones.",
        "I use Vue.js, Three.js and .NET daily.",
        "Why Monday.com? Because of the work.",
    ] {
        let found = code_findings(
            &[sentence(text, &[])],
            &PROFILE,
            POSTING,
            Some("Monday.com Ltd"),
        );
        assert!(found.is_empty(), "{text}: {found:?}");
    }
}

#[test]
fn a_company_or_tool_whose_name_looks_like_a_host_is_not_a_link() {
    let profile = ["Booking.com", "ASP.NET"];
    for text in [
        "At Booking.com I used ASP.NET and Node.js/React.",
        "I want to join Monday.com.",
        "I have used Socket.IO.",
    ] {
        let found = code_findings(
            &[sentence(text, &[])],
            &profile,
            POSTING,
            Some("Monday.com Ltd"),
        );
        assert!(found.is_empty(), "{text}: {found:?}");
    }
}

#[test]
fn findings_are_at_most_ten_of_three_hundred_characters() {
    let many = cut_findings((0..20).map(|_| "é".repeat(400)));
    assert_eq!(many.len(), MAX_FINDINGS);
    assert_eq!(many[0].chars().count(), MAX_FINDING_CHARS);
}

fn judged(number: i64, supported: bool, about_you: bool, problem: Option<&str>) -> Judged {
    Judged {
        number,
        supported,
        about_you,
        problem: problem.map(str::to_string),
    }
}

#[test]
fn the_review_passes_only_when_every_sentence_is_answered_once_and_supported() {
    let letter = [
        sentence("I led a team.", &["team of 4 engineers"]),
        sentence("I like it.", &[]),
    ];
    let pass = [
        judged(1, true, true, None),
        judged(2, true, false, Some("  ")),
    ];
    assert_eq!(review_findings(&letter, &pass), Some(Vec::new()));
    let findings = review_findings(
        &letter,
        &[
            judged(2, true, true, None),
            judged(1, false, true, Some("not a manager")),
        ],
    )
    .unwrap();
    assert_eq!(findings.len(), 2);
    assert!(findings[0].starts_with("Sentence 1: not a manager"));
    assert!(findings[1].contains("nothing from your profile"));
    for unusable in [
        vec![judged(1, true, false, None)],
        vec![judged(1, true, false, None), judged(1, true, false, None)],
        vec![judged(1, true, false, None), judged(3, true, false, None)],
    ] {
        assert_eq!(review_findings(&letter, &unusable), None, "{unusable:?}");
    }
}

#[test]
fn the_greeting_names_the_company_or_the_hiring_team() {
    assert_eq!(greeting(Some("Lumen Pay")), "Dear Lumen Pay team,");
    assert_eq!(greeting(Some("  ")), "Dear hiring team,");
    assert_eq!(greeting(None), "Dear hiring team,");
}

#[test]
fn a_call_costs_at_most_its_bytes_and_its_whole_output() {
    let writer = writing_ceiling("claude-sonnet-5-6", 40_000).unwrap();
    assert_eq!(writer, (40_000 + 2_000) * 2_500 + 12_000 * 10_000);
    let reviewer = writing_ceiling("claude-opus-5-6", 50_000).unwrap();
    assert_eq!(reviewer, (50_000 + 2_000) * 5_000 + 12_000 * 20_000);
    assert!(writing_ceiling("another-model", 1).is_none());
    assert!(writer < reviewer && reviewer < DAILY_WRITING_LIMIT_NANO);
}

#[test]
fn a_phrase_is_placed_in_the_profile() {
    let profile = SentProfile {
        experience: vec![SentExperience {
            company: Some("Acme".to_string()),
            title: Some("Engineer".to_string()),
            highlights: vec!["Served 1,250,000 users".to_string()],
            ..SentExperience::default()
        }],
        skills: vec!["Rust".to_string()],
        ..SentProfile::default()
    };
    assert_eq!(
        place_of("1,250,000 users", &profile).as_deref(),
        Some("Experience: Engineer, Acme")
    );
    assert_eq!(place_of("Rust", &profile).as_deref(), Some("Skills"));
    assert_eq!(place_of("Go", &profile), None);
}

fn facts(stage: Stage) -> WritingFacts {
    WritingFacts {
        stage,
        held: true,
        released: true,
        claimed: false,
        has_description: true,
        has_profile: true,
        has_key: true,
        limit_reached: false,
        paused: false,
    }
}

#[test]
fn a_job_says_where_it_stands_and_what_stops_it() {
    let state = |f: WritingFacts| writing_state(f).map(|(state, _)| state);
    let blocker = |f: WritingFacts| writing_state(f).and_then(|(_, blocker)| blocker);
    assert_eq!(
        state(facts(Stage::Shortlisted)),
        Some(WritingState::Writing)
    );
    let mut queued = facts(Stage::Shortlisted);
    queued.released = false;
    queued.has_key = false;
    assert_eq!(state(queued), Some(WritingState::QueuedBefore));
    assert_eq!(blocker(queued), None);
    let mut drafted = facts(Stage::Drafted);
    assert_eq!(state(drafted), Some(WritingState::FactCheck));
    drafted.claimed = true;
    assert_eq!(state(drafted), Some(WritingState::Reviewing));
    assert_eq!(
        state(facts(Stage::AwaitingApproval)),
        Some(WritingState::WaitingApproval)
    );
    assert_eq!(state(facts(Stage::Ready)), Some(WritingState::Approved));
    assert_eq!(state(facts(Stage::NeedsYou)), Some(WritingState::NeedsYou));
    assert_eq!(state(facts(Stage::Found)), None);
    let mut own = facts(Stage::Shortlisted);
    own.held = false;
    assert_eq!(state(own), None);

    let mut stopped = facts(Stage::Shortlisted);
    stopped.paused = true;
    assert_eq!(blocker(stopped), Some(Blocker::Unavailable));
    stopped.limit_reached = true;
    assert_eq!(blocker(stopped), Some(Blocker::LimitReached));
    stopped.has_description = false;
    assert_eq!(blocker(stopped), Some(Blocker::NoDescription));
    stopped.has_profile = false;
    assert_eq!(blocker(stopped), Some(Blocker::NoProfile));
    stopped.has_key = false;
    assert_eq!(blocker(stopped), Some(Blocker::NoKey));
    stopped.claimed = true;
    assert_eq!(blocker(stopped), None);
}
