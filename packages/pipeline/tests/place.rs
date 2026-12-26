//! Saved places against the ways job boards write a place (job ingest part 2, AC5, AC6 and AC9).
#![allow(clippy::unwrap_used, reason = "a test unwraps its setup")]

use axoflow_pipeline::{
    Criteria, Job, Locations, Profile, complete_place, cut_places, hard_filter, says_remote,
    states_no_place, wanted_first,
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

/// Each row is a saved place, a place of a posting, and whether they are the same place. Every row that is wrong is
/// reported, so one run shows them all.
#[test]
fn real_place_shapes_match_as_the_table_says() {
    const YES: bool = true;
    const NO: bool = false;
    #[rustfmt::skip]
    let table: &[(&str, &str, bool)] = &[
        // A city that both countries have. CA beside a province is Canada.
        ("Richmond, CA", "Richmond, CA", YES),
        ("Richmond, CA", "Richmond, California, United States", YES),
        ("Richmond, CA", "US-CA-Richmond", YES),
        ("Richmond, CA", "CA-Richmond", YES),
        ("Richmond, CA", "Richmond, BC, CA", NO),
        ("Richmond, CA", "Richmond, British Columbia, CA", NO),
        ("Richmond, CA", "Richmond, BC, Canada", NO),
        ("Richmond, BC", "Richmond, BC, CA", YES),
        ("Ontario, CA", "Ontario, CA", YES),
        ("Ontario, CA", "US-CA-Ontario", YES),
        ("Ontario, CA", "US.CA.Ontario", YES),
        ("Ontario, CA", "Ontario, California, United States", YES),
        ("Ontario, CA", "Toronto, Ontario, CA", NO),
        ("Ontario, CA", "Toronto, ON, CA", NO),
        ("Ontario, CA", "Ontario, Canada", NO),
        // A province's name is a city's name too: the state or country written decides.
        ("Canada", "US-CA-Ontario", NO),
        ("Canada", "Ontario, California, United States", NO),
        ("Canada", "Ontario, California", NO),
        ("Canada", "Ontario, CA", NO),
        ("ON", "US-CA-Ontario", NO),
        ("ON", "Ontario, California, United States", NO),
        ("Canada", "Toronto, Ontario, CA", YES),
        ("Canada", "Toronto, Ontario", YES),
        ("Canada", "Ontario", YES),
        ("ON", "Toronto, Ontario, CA", YES),
        ("CA", "Toronto, Ontario, CA", NO),
        ("United States", "Toronto, Ontario, CA", NO),
        ("United States", "US-CA-Ontario", YES),
        // A state's name inside a longer name is not the state.
        ("KS", "Kansas City, MO", NO),
        ("KS", "Kansas City, Missouri", NO),
        ("KS", "US-MO-Kansas-City", NO),
        ("KS", "Kansas City", NO),
        ("KS", "Kansas City, KS", YES),
        ("KS", "Wichita, Kansas", YES),
        ("MO", "Kansas City, Missouri", YES),
        ("United States", "Kansas City, MO", YES),
        ("United States", "Tijuana, Baja California, Mexico", NO),
        ("CA", "Tijuana, Baja California, Mexico", NO),
        ("United States", "West Virginia", YES),
        ("VA", "Charleston, West Virginia", NO),
        ("WA", "Washington, District of Columbia", NO),
        // A state's name as boards write it.
        ("TX", "Austin, Texas", YES),
        ("TX", "Austin, Texas 78701", YES),
        ("TX", "USA - Texas - Austin", YES),
        ("TX", "US Texas Austin", YES),
        ("TX", "Texas Remote", YES),
        ("TX", "Remote - Texas, United States", YES),
        ("CA", "Northern California", YES),
        ("NY", "New York City", YES),
        ("Austin, TX", "Austin Texas", YES),
        ("Santa Clara, CA", "Santa Clara California United States", YES),
        ("United States", "IND.DEL.Home Office", NO),
        ("United States", "USA.VA.Reston", YES),
        ("Canada", "CAN, BC, Remote", YES),
        ("Canada", "Canada Remote AB", YES),
        ("Remote, United States", "Remote, Ontario, CA", NO),
        ("Remote, Canada", "Remote, Ontario, CA", YES),
        // "New York" is the city, with or without its country.
        ("New York, United States", "New York, NY", YES),
        ("New York, United States", "NYC", YES),
        ("New York, United States", "US-NY-New-York", YES),
        ("New York, United States", "Buffalo, NY", NO),
        ("New York, United States", "US-NY-Buffalo", NO),
        ("New York, USA", "New York", YES),
        ("New York, USA", "Buffalo, NY", NO),
        ("New York, USA", "US-NY-Buffalo", NO),
        ("New York City", "Buffalo, NY", NO),
    ];
    let wrong: Vec<String> = table
        .iter()
        .filter(|(saved, location, same)| stop(location, &[saved], &[]).is_none() != *same)
        .map(|(saved, location, same)| format!("{saved} / {location}: want {same}"))
        .collect();
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn an_excluded_place_drops_only_that_place() {
    for (excluded, location) in [
        ("Canada", "US-CA-Ontario"),
        ("Canada", "Ontario, California, United States"),
        ("ON", "US-CA-Ontario"),
        ("New York, United States", "Buffalo, NY"),
        ("New York, USA", "US-NY-Buffalo"),
        ("Richmond, CA", "Richmond, BC, CA"),
    ] {
        assert_eq!(
            stop(location, &[], &[excluded]),
            None,
            "{excluded} must not drop {location}"
        );
    }
}

/// A feed's text is untrusted, and comparing a city takes longer the longer the place is, so only the start of a
/// place, and of a location, is read.
#[test]
fn only_the_start_of_a_very_long_location_is_read() {
    let one_place = format!("{}, Austin, TX", "Somewhere ".repeat(60));
    assert!(stop(&one_place, &["Austin, TX"], &[]).is_some());
    let many = format!("{}Austin, TX", "Belgrade · ".repeat(3_000));
    assert!(stop(&many, &["Austin, TX"], &[]).is_some());
    let repeated = "austin ".repeat(1_000);
    assert!(stop(&repeated, &["Austin, TX"], &[]).is_some());
}

/// Fails with every row of `(saved, location, same place)` that is judged wrongly.
fn assert_rows(rows: &[(String, String, bool)]) {
    let wrong: Vec<String> = rows
        .iter()
        .filter(|(saved, location, same)| stop(location, &[saved], &[]).is_none() != *same)
        .map(|(saved, location, same)| format!("{saved} / {location}: want {same}"))
        .collect();
    assert!(wrong.is_empty(), "{} wrong: {wrong:#?}", wrong.len());
}

/// The shapes the reviews of this job found, and their neighbours.
#[test]
fn places_from_the_reviews_match_as_written() {
    const YES: bool = true;
    const NO: bool = false;
    #[rustfmt::skip]
    let table: &[(&str, &str, bool)] = &[
        // A California city beside a Canadian one in the same place.
        ("San Francisco, CA", "San Francisco, CA or Vancouver, BC", YES),
        ("San Francisco, CA", "San Francisco, CA / Toronto, ON", YES),
        ("San Francisco, CA", "San Francisco, CA, Vancouver, BC", YES),
        ("San Francisco, CA", "Vancouver, BC, San Francisco, CA", YES),
        ("San Francisco, CA", "Toronto, ON or San Francisco, CA", YES),
        ("United States", "San Francisco, CA or Vancouver, BC", YES),
        ("United States", "San Francisco, CA / Toronto, ON", YES),
        ("United States", "San Francisco, CA, Vancouver, BC", YES),
        ("CA", "San Francisco, CA or Vancouver, BC", YES),
        ("CA", "San Francisco, CA / Toronto, ON", YES),
        ("CA", "San Francisco, CA, Vancouver, BC", YES),
        ("Canada", "San Francisco, CA, Vancouver, BC", YES),
        ("Toronto, ON", "San Francisco, CA / Toronto, ON", YES),
        ("Vancouver, CA", "San Francisco, CA or Vancouver, BC", NO),
        ("TX", "Austin, TX, Toronto, Canada", YES),
        ("Canada", "Austin, TX, Toronto, Canada", YES),
        ("United States", "San Francisco, CA / Toronto, Canada", YES),
        // CA first, with the province's name.
        ("Richmond, CA", "CA-British Columbia-Richmond", NO),
        ("Ontario, CA", "CA-Ontario-Toronto", NO),
        ("Ontario, CA", "CA, Ontario, Toronto", NO),
        ("Windsor, CA", "CA-Ontario-Windsor", NO),
        ("CA", "CA-Ontario-Windsor", NO),
        ("United States", "CA, Ontario, Toronto", NO),
        ("Canada", "CA-British Columbia-Richmond", YES),
        ("Windsor, ON", "CA-Ontario-Windsor", YES),
        // Words beside the city Ontario in California.
        ("Ontario, CA", "Greater Ontario, CA", YES),
        ("Ontario, CA", "Hybrid - Ontario, CA", YES),
        ("Ontario, CA", "Ontario, CA 91761", YES),
        ("Ontario, CA", "2000 Convention Center Way, Ontario, CA 91761", YES),
        ("Canada", "Greater Ontario, CA", NO),
        // A state's name beside its city with only a space.
        ("United States", "Austin Texas", YES),
        ("United States", "Texas Austin", YES),
        ("United States", "Boston Massachusetts", YES),
        ("United States", "California San Jose", YES),
        ("TX", "Austin Texas", YES),
        ("TX", "Texas Austin", YES),
        ("Canada", "Toronto Ontario", YES),
        ("Remote, United States", "Remote in Texas", YES),
        ("OK", "Oklahoma City", YES),
        ("United States", "Oklahoma City", YES),
        ("United States", "Kansas City", YES),
        ("Canada", "Quebec City", YES),
        // New York's short name.
        ("NY", "NYC", YES),
        ("NY", "NYC Office", YES),
        ("United States", "NYC", YES),
        ("United States", "NYC Office", YES),
        // Saved words never cross into another country.
        ("California", "Tijuana, Baja California, Mexico", NO),
        ("Canada", "La Cañada Flintridge, CA", NO),
        ("United States", "La Cañada Flintridge, CA", YES),
        // Several places in one.
        ("Canada", "Remote - US/Canada", YES),
        ("Remote, United States", "Remote - US/Canada", YES),
        ("Remote, Canada", "Remote - US or Canada", YES),
        ("Dallas, TX", "Dallas/Fort Worth, TX", YES),
        ("Austin, TX", "US-TX-Austin, US-CA-Santa-Clara", YES),
        ("Santa Clara, CA", "US-TX-Austin, US-CA-Santa-Clara", YES),
        ("Toronto, CA", "San Francisco, CA, Toronto, ON", NO),
    ];
    let rows: Vec<(String, String, bool)> = table
        .iter()
        .map(|(saved, location, same)| (saved.to_string(), location.to_string(), *same))
        .collect();
    assert_rows(&rows);
}

/// Each way of writing one city with its state, in both orders.
#[test]
fn every_shape_of_a_city_in_a_state_reads_the_same() {
    let cities = [
        ("Austin", "TX", "Texas"),
        ("San Jose", "CA", "California"),
        ("Boston", "MA", "Massachusetts"),
        ("Ontario", "CA", "California"),
        ("Richmond", "CA", "California"),
        ("Portland", "OR", "Oregon"),
    ];
    let mut rows = Vec::new();
    for (city, code, name) in cities {
        let link = city.replace(' ', "-");
        let shapes = [
            format!("{city}, {code}"),
            format!("{city}, {name}"),
            format!("{city}, {code}, US"),
            format!("{city}, {name}, United States"),
            format!("{city} {code} 78701"),
            format!("US-{code}-{link}"),
            format!("US, {code}, {city}"),
            format!("USA.{code}.{city}"),
            format!("USA - {name} - {city}"),
            format!("United States, {name}, {city}"),
            format!("Hybrid - {city}, {code}"),
            format!("{city}, {code} (Remote)"),
        ];
        for location in shapes {
            for saved in [
                format!("{city}, {code}"),
                code.to_string(),
                "United States".to_string(),
            ] {
                rows.push((saved, location.clone(), true));
            }
            rows.push(("Canada".to_string(), location.clone(), false));
            rows.push(("NV".to_string(), location.clone(), false));
        }
    }
    // With a space only, for names that are no city's name.
    for (city, code, name) in [("Austin", "TX", "Texas"), ("Boston", "MA", "Massachusetts")] {
        for location in [format!("{city} {name}"), format!("{name} {city}")] {
            for saved in [
                format!("{city}, {code}"),
                code.to_string(),
                "United States".to_string(),
            ] {
                rows.push((saved, location.clone(), true));
            }
        }
    }
    assert_rows(&rows);
}

/// Each way of writing one city with its province, in both orders. None of them is in California.
#[test]
fn every_shape_of_a_city_in_a_province_stays_in_canada() {
    let cities = [
        ("Toronto", "ON", "Ontario"),
        ("Richmond", "BC", "British Columbia"),
        ("Windsor", "ON", "Ontario"),
        ("Ontario", "ON", "Ontario"),
        ("Calgary", "AB", "Alberta"),
    ];
    let mut rows = Vec::new();
    for (city, code, name) in cities {
        let shapes = [
            format!("{city}, {code}"),
            format!("{city}, {code}, CA"),
            format!("{city}, {code}, Canada"),
            format!("{city}, {name}, Canada"),
            format!("CA-{code}-{city}"),
            format!("CA-{name}-{city}"),
            format!("CA, {code}, {city}"),
            format!("CA, {name}, {city}"),
            format!("CAN, {code}, {city}"),
            format!("Canada - {name} - {city}"),
        ];
        for location in shapes {
            for saved in ["Canada", code, name] {
                rows.push((saved.to_string(), location.clone(), true));
            }
            rows.push((format!("{city}, {code}"), location.clone(), true));
            rows.push((format!("{city}, CA"), location.clone(), false));
            rows.push(("CA".to_string(), location.clone(), false));
            rows.push(("United States".to_string(), location.clone(), false));
        }
        // "Ontario, Ontario, CA" is not a shape a board writes.
        if city != name {
            for location in [format!("{city}, {name}, CA"), format!("{city} {name}, CA")] {
                rows.push(("Canada".to_string(), location.clone(), true));
                rows.push((format!("{city}, CA"), location.clone(), false));
                rows.push(("United States".to_string(), location, false));
            }
        }
    }
    assert_rows(&rows);
}

/// Two places in one, joined each way and in both orders: each keeps its own state and country.
#[test]
fn places_joined_in_one_keep_their_own_state_and_country() {
    let mut rows = Vec::new();
    for (first, second) in [
        ("San Francisco, CA", "Toronto, ON"),
        ("San Francisco, CA", "Vancouver, BC, Canada"),
        ("US-CA-San-Francisco", "Toronto, Ontario, CA"),
    ] {
        for join in [" or ", " / ", "/", " and ", " & ", ", "] {
            // A list that starts with its country is parted at the next country only.
            let orders: &[(&str, &str)] = if first.starts_with("US-") && join == ", " {
                &[(second, first)]
            } else {
                &[(first, second), (second, first)]
            };
            for (one, two) in orders {
                let location = format!("{one}{join}{two}");
                for saved in ["San Francisco, CA", "CA", "United States", "Canada"] {
                    rows.push((saved.to_string(), location.clone(), true));
                }
                rows.push(("TX".to_string(), location.clone(), false));
                rows.push(("Toronto, CA".to_string(), location.clone(), false));
            }
        }
    }
    assert_rows(&rows);
}

#[test]
fn an_excluded_city_in_california_keeps_its_namesake_in_canada() {
    for (excluded, location) in [
        ("Richmond, CA", "CA-British Columbia-Richmond"),
        ("Ontario, CA", "CA-Ontario-Toronto"),
        ("Ontario, CA", "CA, Ontario, Toronto"),
        ("Windsor, CA", "CA-Ontario-Windsor"),
        ("California", "Tijuana, Baja California, Mexico"),
    ] {
        assert_eq!(
            stop(location, &[], &[excluded]),
            None,
            "{excluded} must not drop {location}"
        );
    }
}

/// Location strings as boards write them, written after the reader to look for what it gets wrong.
#[test]
fn other_real_location_strings_match_as_written() {
    const YES: bool = true;
    const NO: bool = false;
    #[rustfmt::skip]
    let table: &[(&str, &str, bool)] = &[
        ("Santa Clara, CA", "2100 Logic Drive, Santa Clara, CA 95054", YES),
        ("Remote, United States", "Remote (US)", YES),
        ("Remote, United States", "US-Remote", YES),
        ("Remote, United States", "United States - Remote", YES),
        ("Remote, United States", "Remote - Anywhere in the US", YES),
        ("United States", "Bengaluru, Karnataka, India", NO),
        ("United States", "London, England, United Kingdom", NO),
        ("Seattle, WA", "Seattle, Washington, USA", YES),
        ("WA", "Redmond, WA, US", YES),
        ("DC", "Washington, DC-Baltimore Area", YES),
        ("Washington, DC", "Washington D.C. Metro Area", YES),
        ("Boston, MA", "Greater Boston Area", YES),
        ("New York, NY", "New York, NY (HQ)", YES),
        ("GA", "Home based - Georgia", YES),
        ("United States", "Paris, France", NO),
        ("United States", "Dublin, IE", NO),
        ("Canada", "Vancouver, WA", NO),
        ("Canada", "Vancouver, British Columbia", YES),
        ("United States", "Vancouver, British Columbia", NO),
        ("London, ON", "London, Ontario", YES),
        ("CA", "California - Remote", YES),
        ("CO", "Remote - California, Colorado, New York", YES),
        ("Phoenix, AZ", "AZ - Phoenix", YES),
        ("Austin, TX", "Austin, TX / Remote", YES),
        ("Canada", "Toronto, Canada (Hybrid) or New York, NY", YES),
        ("New York, NY", "Toronto, Canada (Hybrid) or New York, NY", YES),
        ("United States", "Mexico City, Mexico", NO),
        ("United States", "Panama City, Panama", NO),
        ("Salt Lake City, UT", "Salt Lake City, Utah", YES),
        ("Jersey City, NJ", "Jersey City, New Jersey", YES),
        ("MA", "Cambridge, UK", NO),
        ("NC", "Research Triangle Park, NC", YES),
        ("Winston-Salem, NC", "Winston-Salem, North Carolina", YES),
        ("St. Louis, MO", "St. Louis, MO", YES),
        ("United States", "Wilmington, DE", YES),
        ("KS", "Kansas City Metro Area", NO),
        ("NC", "Virtual, North Carolina, USA", YES),
        ("Miami, FL", "Miami, Florida - Remote", YES),
        ("Canada", "US & Canada", YES),
        ("United States", "US & Canada", YES),
        ("Toronto, ON", "Chicago, IL; Toronto, ON, CAN", YES),
        ("San Jose, CA", "San Jose, CA, Austin, TX, Toronto, ON", YES),
        ("Austin, TX", "San Jose, CA, Austin, TX, Toronto, ON", YES),
        ("Toronto, CA", "San Jose, CA, Austin, TX, Toronto, ON", NO),
        ("Ontario, CA", "Ontario, CA 91761-1234", YES),
        ("Canada", "Montreal, QC, CA", YES),
        ("United States", "Toronto, ON, CA M5V 2T6", NO),
        ("Portland, OR", "Portland, OR or Seattle, WA", YES),
        ("Seattle, WA", "Portland, OR or Seattle, WA", YES),
        ("Austin, TX", "TX, Austin", YES),
        ("United States", "Durham, North Carolina or Remote (US)", YES),
        ("Waterloo, ON", "Kitchener-Waterloo, ON, Canada", YES),
        ("ON", "Kitchener-Waterloo, ON, Canada", YES),
        ("Denver, CO", "Los Angeles, CA, or Denver, CO", YES),
        ("Arlington, VA", "Washington, DC or Arlington, VA", YES),
        ("United States", "Pune, MH 411045, India", NO),
        ("Canada", "San Francisco, CA; Remote - Canada", YES),
    ];
    let rows: Vec<(String, String, bool)> = table
        .iter()
        .map(|(saved, location, same)| (saved.to_string(), location.to_string(), *same))
        .collect();
    assert_rows(&rows);
    assert_eq!(stop("Paris, France", &[], &["Paris, TX"]), None);
    assert_eq!(stop("Cambridge, UK", &[], &["Cambridge, MA"]), None);
}

/// Job ingest part 3, AC1: a code after "or", "/" or a comma is the state, and DC drops only the name Washington.
#[test]
fn a_code_after_the_first_word_is_the_state_and_dc_keeps_the_code_wa() {
    const YES: bool = true;
    const NO: bool = false;
    #[rustfmt::skip]
    let table: &[(&str, &str, bool)] = &[
        ("CA", "Remote in NY or CA", YES),
        ("California", "Remote - NY, NJ, or CA", YES),
        ("CA", "Remote - US (TX, CO, or CA)", YES),
        ("CA", "Remote - WA/OR/CA", YES),
        ("Canada", "Remote in NY or CA", NO),
        ("Canada", "Remote - NY, NJ, or CA", NO),
        ("Canada", "Remote - US (TX, CO, or CA)", NO),
        ("Canada", "Remote - WA/OR/CA", NO),
        ("VA", "Washington, DC/MD/VA", YES),
        ("MD", "Washington, DC/MD/VA", YES),
        ("KY", "Cincinnati, OH/KY/IN", YES),
        ("IN", "Cincinnati, OH/KY/IN", YES),
        ("VA", "Raleigh, NC or VA", YES),
        ("WA", "Remote - CA, DC, NY, WA", YES),
        ("WA", "Remote (CA, CO, DC, NY, WA)", YES),
        ("WA", "US - CA, DC, NY, WA", YES),
        ("WA", "Washington, DC", NO),
        ("WA", "Washington, District of Columbia", NO),
        ("IN", "IN-Bangalore", NO),
        ("United States", "IN-Bangalore", NO),
    ];
    let rows: Vec<(String, String, bool)> = table
        .iter()
        .map(|(saved, location, same)| (saved.to_string(), location.to_string(), *same))
        .collect();
    assert_rows(&rows);
}

/// Job ingest part 3, AC3: a place is completed from the state and country that the board states.
#[test]
fn a_place_is_completed_from_what_the_board_states() {
    #[rustfmt::skip]
    let table: &[(&str, Option<&str>, &str, &str)] = &[
        ("San Francisco", Some("California"), "United States", "San Francisco, CA"),
        ("New York City", Some("New York"), "United States", "New York City, NY"),
        ("Portland", Some("OR"), "US", "Portland, OR"),
        ("Vancouver", Some("British Columbia"), "Canada", "Vancouver, BC"),
        ("Chicago", None, "US", "Chicago, United States"),
        ("Remote", Some("California"), "United States", "Remote, United States"),
        ("Springfield", Some("Bay Area"), "United States", "Springfield, United States"),
        ("Washington, DC", Some("District of Columbia"), "United States", "Washington, DC"),
        ("US - Remote", None, "United States", "US - Remote"),
        ("Ontario - Remote", Some(""), "Canada", "Ontario - Remote"),
        ("San Francisco or New York", Some("California"), "United States", "San Francisco or New York"),
        ("London, UK", Some("Greater London"), "United Kingdom", "London, UK"),
        ("Bangalore", Some("India"), "India", "Bangalore"),
        // A country's code, and a state that is in the other country.
        ("Toronto", Some("Ontario"), "CA", "Toronto, ON"),
        ("Toronto", Some("Texas"), "Canada", "Toronto, Canada"),
    ];
    for (text, state, country, expected) in table {
        assert_eq!(
            complete_place(text, *state, Some(country)),
            *expected,
            "{text} / {state:?} / {country}"
        );
    }
    assert_eq!(complete_place("Chicago", Some("Illinois"), None), "Chicago");
}

#[test]
fn remote_is_said_by_the_whole_word_only() {
    for location in [
        "Austin, TX (Remote)",
        "US-Remote",
        "Toronto · Remote - Canada",
        "REMOTE",
    ] {
        assert!(says_remote(location), "{location}");
    }
    for location in ["Austin, TX", "Remotely Town", ""] {
        assert!(!says_remote(location), "{location}");
    }
}
