//! Saved places against the ways job boards write a place (job ingest part 2, AC5, AC6 and AC9).
#![allow(clippy::unwrap_used, reason = "a test unwraps its setup")]

use axoflow_pipeline::{
    Criteria, Job, Locations, Profile, cut_places, hard_filter, states_no_place, wanted_first,
};

fn strings(values: &[&str]) -> Option<Vec<String>> {
    Some(values.iter().map(|value| value.to_string()).collect())
}

fn rules(allow: &[&str], block: &[&str]) -> Locations {
    Locations {
        always_allow: None,
        allow: strings(allow),
        block: strings(block),
    }
}

/// Why the location rule stops a posting at `location`, or None.
fn stop(location: &str, allow: &[&str], block: &[&str]) -> Option<String> {
    let criteria = Criteria {
        locations: Some(rules(allow, block)),
        ..Criteria::default()
    };
    let job = Job {
        location: Some(location.to_string()),
        ..Job::default()
    };
    hard_filter(&job, &criteria, &Profile::default(), 0.0)
}

/// Checks a saved wanted place against places it must and must not match.
fn check(saved: &str, matching: &[&str], other: &[&str]) {
    for location in matching {
        assert_eq!(stop(location, &[saved], &[]), None, "{saved} / {location}");
    }
    for location in other {
        assert!(
            stop(location, &[saved], &[]).is_some(),
            "{saved} must not match {location}"
        );
    }
}

#[test]
fn a_city_and_state_matches_the_state_as_code_or_name_in_any_order() {
    check(
        "Santa Clara, CA",
        &[
            "Santa Clara, CA",
            "US-CA-Santa-Clara",
            "US, CA, Santa Clara",
            "US CA Santa Clara",
            "Santa Clara, California, United States",
            "CA-Santa-Clara",
            "US.CA.Santa Clara",
        ],
        &["Santa Cruz, CA", "Santa Clara, Cuba", "Santa Clara, UT"],
    );
    check(
        "San Jose, CA",
        &["CA-San-Jose", "San José, California"],
        &["San Jose, Costa Rica", "CR, San Jose"],
    );
    check(
        "Austin, TX",
        &["Austin, Texas", "US-TX-Austin"],
        &["Austin, MN", "Austin, Minnesota"],
    );
    check(
        "Santa Clara, California, USA",
        &["US-CA-Santa-Clara"],
        &["US-CA-San-Jose"],
    );
}

#[test]
fn a_city_alone_matches_beside_its_country_and_a_few_words_only() {
    check(
        "Santa Clara, CA",
        &[
            "Santa Clara",
            "Santa Clara, US",
            "Santa Clara, United States of America",
            "Santa Clara Office",
            "Remote, Santa Clara",
            "Hybrid - Greater Santa Clara Metro Area",
            "Santa Clara HQ",
        ],
        &["Santa Clara, Canada", "Santa Clara Tower, Lisbon"],
    );
    check(
        "London, ON",
        &["London, Canada"],
        &["London, United Kingdom"],
    );
}

#[test]
fn new_york_means_the_city_and_nyc() {
    check(
        "New York",
        &["New York", "NYC", "New York, NY", "US-NY-New-York"],
        &["Buffalo, NY", "US-NY-Buffalo"],
    );
    check(
        "New York, NY",
        &["NYC", "New York, New York"],
        &["Buffalo, NY", "Buffalo, New York"],
    );
}

#[test]
fn a_state_matches_any_place_in_it_by_code_or_name() {
    for saved in ["Texas", "TX", "Texas, United States"] {
        check(
            saved,
            &["Austin, TX", "US-TX-Austin", "Dallas, Texas", "TX-Austin"],
            &["Boston, MA", "Austin, tx"],
        );
    }
    // A two-letter code is only the state, never the word.
    check("OR", &["Portland, OR"], &["Remote or hybrid, Boston, MA"]);
    check(
        "IN",
        &["Indianapolis, IN"],
        &["Remote in Texas", "IN-Bangalore"],
    );
    check("Virginia", &["Reston, VA"], &["Charleston, WV"]);
    check(
        "WA",
        &["Seattle, WA"],
        &["Washington, DC", "Washington, D.C."],
    );
    check(
        "Charleston, VA",
        &["Charleston, VA"],
        &["Charleston, West Virginia"],
    );
}

#[test]
fn a_country_matches_its_names_and_its_states() {
    for saved in ["United States", "USA", "US", "U.S."] {
        check(
            saved,
            &[
                "Austin, TX",
                "USA Remote",
                "United States of America",
                "Remote - US",
                "U.S. Remote",
                "USA, UT, Salt Lake City",
                "USA.VA.Reston",
                "US, DE, Wilmington",
                "Washington, D.C.",
                "New York",
            ],
            &[
                "IN-Bangalore",
                "DE-Berlin",
                "DE, Germany, Berlin",
                "Berlin, Germany",
                "IND.DEL.Home Office",
                "Toronto, ON, Canada",
                "Toronto, ON, CA",
                "CA-Toronto",
                "San Jose, Costa Rica",
            ],
        );
    }
    check(
        "Canada",
        &[
            "Toronto, ON",
            "CAN, BC, Remote",
            "CA-Toronto",
            "Montréal, Québec",
            "Canada Remote AB",
        ],
        &["Austin, TX", "US, CA, Santa Clara"],
    );
}

#[test]
fn a_saved_city_confirms_a_state_code_that_is_also_a_country() {
    check("San Diego, CA", &["CA-San-Diego"], &["CA-Toronto"]);
    check("Indianapolis, IN", &["IN-Indianapolis"], &["IN-Bangalore"]);
}

#[test]
fn remote_in_a_country_needs_both() {
    check(
        "Remote, United States",
        &[
            "Remote, United States",
            "USA Remote",
            "US, CA, Remote",
            "Remote - TX",
            "United States (Remote)",
        ],
        &["Remote", "Austin, TX", "Remote, Canada", "CAN, AB, Remote"],
    );
    check("Remote, CA", &["US-CA-Remote"], &["Remote", "Remote, TX"]);
}

#[test]
fn anything_else_matches_its_words_without_case_accents_or_punctuation() {
    check("Berlin", &["Berlin, Germany", "DE-BERLIN"], &["Bernau"]);
    check("Remote", &["Remote", "US, Remote"], &["Remotely Town"]);
    check("Tel Aviv", &["Israel-Tel-Aviv"], &["Tel Mond"]);
    check("Zurich", &["Zürich"], &["Zug"]);
    for blank in ["", "  ", "-", "*", ", ."] {
        check(blank, &[], &["US-CA-Santa-Clara", "Berlin"]);
    }
}

#[test]
fn several_places_pass_when_one_is_wanted_and_not_excluded() {
    let posting = "Austin, TX · Belgrade";
    assert_eq!(stop(posting, &["Austin, TX"], &[]), None);
    assert_eq!(stop(posting, &["Austin, TX"], &["Belgrade"]), None);
    assert_eq!(
        stop(posting, &["Dallas, TX"], &[]).unwrap(),
        "location not in the allowed list"
    );
    assert_eq!(
        stop(posting, &[], &["Austin", "Belgrade"]).unwrap(),
        "location blocked: Austin"
    );
    for separator in [";", "|", "\n"] {
        let posting = format!("Belgrade{separator}Austin, TX");
        assert_eq!(stop(&posting, &["Austin, TX"], &[]), None, "{posting:?}");
    }
    // A placeholder beside a place says nothing.
    assert!(stop("Belgrade · N/A", &["Austin"], &[]).is_some());
    assert_eq!(stop("N/A · Multiple Locations", &["Austin"], &[]), None);
}

#[test]
fn an_excluded_city_and_state_needs_the_state() {
    assert_eq!(stop("Paris", &[], &["Paris, TX"]), None);
    assert!(stop("Paris, TX", &[], &["Paris, TX"]).is_some());
    assert!(stop("US-TX-Paris", &[], &["Paris, TX"]).is_some());
}

#[test]
fn an_always_allowed_place_passes_whatever_is_excluded() {
    let criteria = Criteria {
        locations: Some(Locations {
            always_allow: strings(&["Remote"]),
            ..rules(&["Austin"], &["Europe"])
        }),
        ..Criteria::default()
    };
    let job = Job {
        location: Some("Remote, Europe".to_string()),
        ..Job::default()
    };
    assert_eq!(hard_filter(&job, &criteria, &Profile::default(), 0.0), None);
}

#[test]
fn places_that_say_nothing_are_known() {
    for text in ["", " ", "N/A", "Multiple Locations", "Various", "-"] {
        assert!(states_no_place(text), "{text}");
    }
    assert!(!states_no_place("Berlin"));
}

#[test]
fn the_wanted_places_come_first() {
    let austin = rules(&["Austin, TX"], &[]);
    let berlin = rules(&["Berlin"], &[]);
    let location = "Belgrade · Austin, TX · Berlin";
    assert_eq!(
        wanted_first(location, &[&austin]),
        "Austin, TX · Belgrade · Berlin"
    );
    assert_eq!(
        wanted_first(location, &[&berlin, &austin]),
        "Austin, TX · Berlin · Belgrade"
    );
    assert_eq!(
        wanted_first(location, &[&rules(&[], &["Belgrade"])]),
        "Austin, TX · Berlin · Belgrade"
    );
    // An order that does not change keeps the text as written.
    assert_eq!(
        wanted_first("Austin, TX; Belgrade", &[&austin]),
        "Austin, TX; Belgrade"
    );
    assert_eq!(wanted_first(location, &[]), location);
}

#[test]
fn a_long_location_is_cut_at_a_whole_place() {
    let places: Vec<String> = (0..60).map(|n| format!("Somewhere Far {n}")).collect();
    let cut = cut_places(&places.join(" · "), 500);
    assert!(cut.chars().count() <= 500);
    assert!(cut.starts_with("Somewhere Far 0 · "));
    let last = cut.rsplit(" · ").next().unwrap();
    assert!(places.iter().any(|place| place == last), "{last}");
    assert_eq!(cut_places("Austin · Berlin", 500), "Austin · Berlin");
    assert_eq!(cut_places(&"a".repeat(600), 500), "a".repeat(500));
}
