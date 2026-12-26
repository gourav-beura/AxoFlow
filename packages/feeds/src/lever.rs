//! Lever: `GET /v0/postings/{board}?mode=json`, a JSON array of postings.

use axoflow_pipeline::Job;
use serde::Deserialize;
use serde_json::Value;

use crate::error::FeedError;
use crate::feed::{Collect, Feed, id_text, is_remote, location_of, stated_place, usable, web_link};
use crate::http::Client;
use crate::platform::{Platform, encode, segment};

const DEFAULT_ORIGIN: &str = "https://api.lever.co";

/// A field of the wrong type reads as none (see `feed::lenient`), so it does not fail the posting.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Posting {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    id: Option<Value>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    text: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    hosted_url: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    categories: Option<Categories>,
    /// The country of the main location only.
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    country: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    workplace_type: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    created_at: Option<f64>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    description_plain: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    lists: Option<Vec<Value>>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    additional_plain: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Categories {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    all_locations: Option<Vec<Value>>,
}

impl Categories {
    /// The main location, completed with the country, and then the others as written. The list holds the main one
    /// again, which is left out there.
    fn places(&self, country: Option<&str>) -> Vec<String> {
        let main = self.location.as_deref().map(str::trim);
        let completed = main.and_then(|main| stated_place(main, None, country));
        let others = self
            .all_locations
            .iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|other| Some(*other) != main)
            .map(str::to_string);
        completed.into_iter().chain(others).collect()
    }
}

#[derive(Deserialize)]
struct Section {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    text: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    content: Option<String>,
}

pub(crate) fn read(client: &Client, board: &str) -> Result<Feed, FeedError> {
    let name = segment(Platform::Lever, board)?;
    let path = format!("/v0/postings/{}?mode=json", encode(&name));
    let text = client.get(Platform::Lever, board, DEFAULT_ORIGIN, &path)?;
    let items: Vec<Value> = serde_json::from_str(&text).map_err(|_| unexpected(board))?;
    let mut collect = Collect::default();
    for item in &items {
        let job = Posting::deserialize(item)
            .ok()
            .and_then(|posting| posting.into_job(&name));
        collect.push(job);
    }
    Ok(collect.finish(false))
}

impl Posting {
    fn into_job(self, company: &str) -> Option<Job> {
        // The description is the plain text, then each list's heading and body, then the additional text. A
        // requirement that appears only in a list reaches the screen this way.
        let mut parts = vec![self.description_plain];
        for item in self.lists.unwrap_or_default() {
            if let Ok(section) = Section::deserialize(&item) {
                parts.push(section.text);
                parts.push(section.content);
            }
        }
        parts.push(self.additional_plain);
        let description: Vec<String> = parts
            .into_iter()
            .flatten()
            .filter(|part| !part.trim().is_empty())
            .collect();
        let places = self.categories.map_or_else(Vec::new, |categories| {
            categories.places(self.country.as_deref())
        });
        Some(Job {
            title: usable(self.text)?,
            company: company.to_string(),
            requisition_id: id_text(self.id),
            url: web_link(self.hosted_url)?,
            location: location_of(places, is_remote(self.workplace_type.as_deref())),
            description: usable(Some(description.join("\n\n"))),
            posted_at: self.created_at,
            ..Job::default()
        })
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Lever,
        board: board.to_string(),
    }
}
