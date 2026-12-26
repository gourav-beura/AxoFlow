//! AC2: Lever. The reply is a JSON array, and the description includes the lists.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use axoflow_pipeline::{Criteria, Job, Locations, Profile, hard_filter};
use support::{Reply, Server, read_from};

const BODY: &str = r#"[
  {"id":"a1","text":"Platform Engineer","hostedUrl":"https://jobs.lever.co/acme/a1",
   "categories":{"location":"Berlin","team":"Infra"},"createdAt":1796912551123,
   "descriptionPlain":"Run the platform.",
   "lists":[{"text":"Requirements","content":"<li>5+ years of Go</li>"}],
   "additionalPlain":"Equal opportunity."},
  {"id":"a2","text":"Designer","hostedUrl":"https://jobs.lever.co/acme/a2",
   "categories":null,"createdAt":null,"descriptionPlain":null,"lists":null,"additionalPlain":null}
]"#;

#[test]
fn reads_the_array_and_puts_the_lists_into_the_description() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");

    let requests = server.requests();
    assert_eq!(requests[0].target, "/v0/postings/acme?mode=json");

    let first = &feed.postings[0];
    assert_eq!(first.title, "Platform Engineer");
    assert_eq!(first.company, "acme");
    assert_eq!(first.url, "https://jobs.lever.co/acme/a1");
    assert_eq!(first.location.as_deref(), Some("Berlin"));
    assert_eq!(first.posted_at, Some(1_796_912_551_123.0));
    let description = first.description.as_deref().expect("description");
    assert!(description.starts_with("Run the platform."));
    assert!(description.contains("Requirements"));
    assert!(
        description.contains("5+ years of Go"),
        "a requirement that only a list holds reaches the screen"
    );
    assert!(description.ends_with("Equal opportunity."));
}

#[test]
fn a_posting_with_nothing_in_it_still_has_its_title_and_url() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");
    let second = &feed.postings[1];
    assert_eq!(second.location, None);
    assert_eq!(second.description, None);
    assert_eq!(second.posted_at, None);
}

#[test]
fn an_empty_array_is_a_valid_result() {
    let server = Server::start(|_| Reply::json(200, "[]"));
    let feed = read_from(&server.origin, Platform::Lever, "spotify").expect("feed reads");
    assert!(feed.postings.is_empty());
}

/// The location of each posting of a board that sends these, each with a title and a link added.
fn locations(postings: &[serde_json::Value]) -> Vec<Option<String>> {
    let postings: Vec<serde_json::Value> = postings
        .iter()
        .map(|posting| {
            let mut posting = posting.clone();
            posting["text"] = serde_json::json!("Engineer");
            posting["hostedUrl"] = serde_json::json!("https://jobs.example/1");
            posting
        })
        .collect();
    let body = serde_json::Value::Array(postings).to_string();
    let server = Server::start(move |_| Reply::json(200, &body));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");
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

/// AC5. The country describes only the main location, which `allLocations` holds again.
#[test]
fn every_location_is_read_and_the_main_one_is_completed() {
    let found = locations(&[serde_json::json!({
        "categories": { "location": "Chicago", "allLocations": ["Chicago", "Toronto, ON"] },
        "country": "US"
    })]);
    assert_eq!(
        found[0].as_deref(),
        Some("Chicago, United States · Toronto, ON")
    );
}

/// AC6.
#[test]
fn a_job_marked_remote_says_so_on_each_place() {
    let found = locations(&[
        serde_json::json!({ "categories": { "location": "New York, NY" }, "workplaceType": "remote" }),
        serde_json::json!({ "categories": { "location": "New York, NY" }, "workplaceType": "hybrid" }),
        serde_json::json!({ "categories": { "location": "Remote", "allLocations": ["Remote", "Boston, MA"] },
            "country": "US", "workplaceType": "Remote" }),
    ]);
    assert_eq!(
        found,
        [
            Some("New York, NY (Remote)".to_string()),
            Some("New York, NY".to_string()),
            Some("Remote, United States · Boston, MA (Remote)".to_string()),
        ]
    );
    assert!(matches("Remote", "New York, NY (Remote)"));
    assert!(!matches("Remote", "New York, NY"));
}

/// A placeholder or empty entry is no place, so marking the job remote must not turn it into one.
#[test]
fn a_remote_job_gains_no_place_from_a_placeholder_or_empty_entry() {
    let found = locations(&[
        serde_json::json!({ "categories": { "allLocations": ["N/A"] }, "workplaceType": "remote" }),
        serde_json::json!({ "categories": { "location": "N/A", "allLocations": ["N/A", "", "  ", "TBD"] },
            "country": "US", "workplaceType": "remote" }),
        serde_json::json!({ "categories": { "location": "", "allLocations": [""] }, "workplaceType": "remote" }),
        serde_json::json!({ "categories": { "location": "Lisbon", "allLocations": ["Lisbon", "", " N/A "] },
            "workplaceType": "remote" }),
    ]);
    assert_eq!(
        found,
        [None, None, None, Some("Lisbon (Remote)".to_string())]
    );
}

#[test]
fn an_unusable_field_or_entry_is_left_out_alone() {
    let found = locations(&[
        serde_json::json!({ "categories": { "location": "N/A", "allLocations": [3, "N/A", "Lisbon", null] },
            "country": 7, "workplaceType": ["remote"] }),
        serde_json::json!({ "categories": { "location": "Paris", "allLocations": "Lyon" }, "country": null }),
    ]);
    assert_eq!(
        found,
        [Some("Lisbon".to_string()), Some("Paris".to_string())]
    );
}
