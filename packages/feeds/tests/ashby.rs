//! AC3: Ashby. An object with a `jobs` array.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use axoflow_pipeline::{Criteria, Job, Locations, Profile, hard_filter};
use support::{Reply, Server, read_from};

const BODY: &str = r#"{"jobs":[
  {"id":"x1","title":"Software Engineer","location":"Remote","jobUrl":"https://jobs.ashbyhq.com/acme/x1",
   "descriptionPlain":"Ship features.","publishedAt":"2026-12-10T14:22:31.123+00:00","secondaryLocations":[]},
  {"id":"x2","title":"Recruiter","location":"","jobUrl":"","descriptionPlain":null,"publishedAt":null}
]}"#;

#[test]
fn reads_each_posting_with_the_ashby_fields() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");

    assert_eq!(server.requests()[0].target, "/posting-api/job-board/acme");
    assert_eq!(feed.skipped, 1, "a posting with no URL is skipped");
    let first = &feed.postings[0];
    assert_eq!(first.title, "Software Engineer");
    assert_eq!(first.company, "acme");
    assert_eq!(first.url, "https://jobs.ashbyhq.com/acme/x1");
    assert_eq!(first.location.as_deref(), Some("Remote"));
    assert_eq!(first.description.as_deref(), Some("Ship features."));
    assert_eq!(first.posted_at, Some(1_796_912_551_123.0));
}

#[test]
fn an_empty_location_becomes_none() {
    let server = Server::start(|_| {
        Reply::json(
            200,
            r#"{"jobs":[{"title":"A","jobUrl":"https://x","location":""}]}"#,
        )
    });
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");
    assert_eq!(feed.postings[0].location, None);
}

/// The location of each job of a board that sends these jobs, each with a title and a link added.
fn locations(jobs: &[serde_json::Value]) -> Vec<Option<String>> {
    let jobs: Vec<serde_json::Value> = jobs
        .iter()
        .map(|job| {
            let mut job = job.clone();
            job["title"] = serde_json::json!("Engineer");
            job["jobUrl"] = serde_json::json!("https://jobs.example/1");
            job
        })
        .collect();
    let body = serde_json::json!({ "jobs": jobs }).to_string();
    let server = Server::start(move |_| Reply::json(200, &body));
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");
    feed.postings.into_iter().map(|job| job.location).collect()
}

/// Whether the location rule keeps a job at `location` when `wanted` is the only saved place.
fn matches(wanted: &str, location: &str) -> bool {
    let criteria = Criteria {
        locations: Some(Locations {
            allow: Some(vec![wanted.to_string()]),
            ..Locations::default()
        }),
        ..Criteria::default()
    };
    let job = Job {
        location: Some(location.to_string()),
        ..Job::default()
    };
    hard_filter(&job, &criteria, &Profile::default(), 0.0).is_none()
}

/// AC4. The documented reply wraps the main address in `postalAddress` and not the others, so both shapes are read.
#[test]
fn every_location_is_completed_from_its_own_address() {
    let found = locations(&[serde_json::json!({
        "location": "San Francisco",
        "address": { "postalAddress": { "addressRegion": "California", "addressCountry": "United States" } },
        "secondaryLocations": [
            { "location": "New York City",
              "address": { "postalAddress": { "addressRegion": "New York", "addressCountry": "USA" } } },
            { "location": "London, UK",
              "address": { "addressRegion": "England", "addressCountry": "United Kingdom" } },
            { "location": "Portland", "address": { "addressRegion": "Oregon", "addressCountry": "US" } }
        ]
    })]);
    assert_eq!(
        found[0].as_deref(),
        Some("San Francisco, CA · New York City, NY · London, UK · Portland, OR")
    );
}

/// AC4. The saved places that the location of a job like the one above must and must not match.
#[test]
fn the_locations_of_a_job_match_the_saved_places() {
    let found = locations(&[serde_json::json!({
        "location": "San Francisco",
        "address": { "postalAddress": { "addressRegion": "California", "addressCountry": "United States" } },
        "secondaryLocations": [
            { "location": "New York City",
              "address": { "postalAddress": { "addressRegion": "New York", "addressCountry": "USA" } } },
            { "location": "London, UK",
              "address": { "addressRegion": "England", "addressCountry": "United Kingdom" } }
        ]
    })]);
    let location = found[0].as_deref().expect("a location");
    assert_eq!(
        location,
        "San Francisco, CA · New York City, NY · London, UK"
    );
    assert!(matches("New York, NY", location));
    assert!(matches("CA", location));
    assert!(!matches("Portland, OR", location));
}

#[test]
fn a_remote_job_gains_no_place_from_a_placeholder_or_empty_entry() {
    let found = locations(&[
        serde_json::json!({ "location": "", "workplaceType": "Remote",
            "secondaryLocations": [{ "location": "N/A", "address": { "addressCountry": "US" } },
                { "location": "  " }, { "location": "" }, {}] }),
        serde_json::json!({ "location": "Lisbon", "workplaceType": "Remote",
            "secondaryLocations": [{ "location": "" }, { "location": " TBD " }] }),
    ]);
    assert_eq!(found, [None, Some("Lisbon (Remote)".to_string())]);
}

/// AC6. `isRemote` is true for hybrid jobs too, so only `workplaceType` counts.
#[test]
fn a_job_marked_remote_says_so_on_each_place_once() {
    let found = locations(&[
        serde_json::json!({ "location": "Madrid, Spain", "workplaceType": "Remote" }),
        serde_json::json!({ "location": "Madrid, Spain", "workplaceType": "Hybrid", "isRemote": true }),
        serde_json::json!({ "location": "Remote - Spain", "workplaceType": "REMOTE",
            "secondaryLocations": [{ "location": "Lisbon" }] }),
        serde_json::json!({ "location": "N/A", "workplaceType": "Remote" }),
    ]);
    assert_eq!(
        found,
        [
            Some("Madrid, Spain (Remote)".to_string()),
            Some("Madrid, Spain".to_string()),
            Some("Remote - Spain · Lisbon (Remote)".to_string()),
            None,
        ]
    );
    assert!(matches("Remote", "Madrid, Spain (Remote)"));
    assert!(!matches("Remote", "Madrid, Spain"));
}

#[test]
fn an_unusable_field_or_entry_is_left_out_alone() {
    let found = locations(&[
        serde_json::json!({ "location": "N/A", "address": 5, "workplaceType": 5,
            "secondaryLocations": [7, { "location": 7 }, { "location": "Lisbon", "address": "x" },
                { "location": "Austin", "address": { "postalAddress": { "addressRegion": 4, "addressCountry": "US" } } },
                { "location": "None", "address": { "addressCountry": "US" } },
                { "location": "Lisbon" }] }),
        serde_json::json!({ "location": "Paris", "secondaryLocations": "Lyon" }),
    ]);
    assert_eq!(
        found,
        [
            Some("Lisbon · Austin, United States".to_string()),
            Some("Paris".to_string()),
        ]
    );
}

#[test]
fn a_long_place_is_cut_to_five_hundred_characters() {
    let found = locations(&[serde_json::json!({ "location": "a".repeat(600) })]);
    assert_eq!(found[0].as_deref(), Some("a".repeat(500).as_str()));
}
