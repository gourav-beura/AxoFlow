//! Ashby: `GET /posting-api/job-board/{board}`, an object with a `jobs` array.

use axoflow_pipeline::Job;
use serde::Deserialize;
use serde_json::Value;

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, id_text, is_remote, location_of, stated_place, usable, web_link};
use crate::http::Client;
use crate::platform::{Platform, encode, segment};

const DEFAULT_ORIGIN: &str = "https://api.ashbyhq.com";

#[derive(Deserialize)]
struct Envelope {
    jobs: Vec<Value>,
}

/// A field of the wrong type reads as none (see `feed::lenient`), so it does not fail the posting.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Posting {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    id: Option<Value>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    title: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    job_url: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    address: Option<Address>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    secondary_locations: Option<Vec<Value>>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    workplace_type: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    description_plain: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    published_at: Option<String>,
}

/// The address of one location. The main location wraps it in `postalAddress`; Ashby's documentation shows the others
/// without that wrapper. Both are read, and the wrapper counts first.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Address {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    postal_address: Option<PostalAddress>,
    #[serde(flatten)]
    unwrapped: PostalAddress,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PostalAddress {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    address_region: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    address_country: Option<String>,
}

#[derive(Deserialize)]
struct Secondary {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    address: Option<Address>,
}

fn place(location: Option<&str>, address: Option<&Address>) -> Option<String> {
    let postal = address.map(|address| {
        address
            .postal_address
            .as_ref()
            .unwrap_or(&address.unwrapped)
    });
    stated_place(
        location?,
        postal.and_then(|postal| postal.address_region.as_deref()),
        postal.and_then(|postal| postal.address_country.as_deref()),
    )
}

pub(crate) fn read(client: &Client, board: &str) -> Result<Feed, FeedError> {
    let name = segment(Platform::Ashby, board)?;
    let path = format!("/posting-api/job-board/{}", encode(&name));
    let text = client.get(Platform::Ashby, board, DEFAULT_ORIGIN, &path)?;
    let envelope: Envelope = serde_json::from_str(&text).map_err(|_| unexpected(board))?;
    let mut collect = Collect::default();
    for item in &envelope.jobs {
        let job = Posting::deserialize(item)
            .ok()
            .and_then(|posting| posting.into_job(&name));
        collect.push(job);
    }
    Ok(collect.finish(false))
}

impl Posting {
    /// The main location and then each of the others.
    fn places(&self) -> Vec<String> {
        let main = place(self.location.as_deref(), self.address.as_ref());
        let others = self
            .secondary_locations
            .iter()
            .flatten()
            .filter_map(|item| Secondary::deserialize(item).ok())
            .filter_map(|other| place(other.location.as_deref(), other.address.as_ref()));
        main.into_iter().chain(others).collect()
    }

    fn into_job(self, company: &str) -> Option<Job> {
        let location = location_of(self.places(), is_remote(self.workplace_type.as_deref()));
        Some(Job {
            title: usable(self.title)?,
            company: company.to_string(),
            requisition_id: id_text(self.id),
            url: web_link(self.job_url)?,
            location,
            description: usable(self.description_plain),
            posted_at: self.published_at.as_deref().and_then(dates::from_rfc3339),
            ..Job::default()
        })
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Ashby,
        board: board.to_string(),
    }
}
