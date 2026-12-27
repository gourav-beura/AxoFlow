//! Greenhouse: `GET /v1/boards/{board}/jobs?content=true`, an object with a `jobs` array.

use axoflow_pipeline::Job;
use axoflow_pipeline::company::sent_name;
use serde::Deserialize;
use serde_json::Value;

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, id_text, usable, web_link};
use crate::http::Client;
use crate::platform::{Platform, encode, segment};

const DEFAULT_ORIGIN: &str = "https://boards-api.greenhouse.io";

#[derive(Deserialize)]
struct Envelope {
    jobs: Vec<Value>,
}

/// A field of the wrong type reads as none (see `feed::lenient`), so it does not fail the posting.
#[derive(Deserialize)]
struct Posting {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    id: Option<Value>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    title: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    absolute_url: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<Named>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    content: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    first_published: Option<String>,
    /// The company's name as the board shows it. Not every board sends it.
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    company_name: Option<String>,
}

#[derive(Deserialize)]
struct Named {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    name: Option<String>,
}

pub(crate) fn read(client: &Client, board: &str) -> Result<Feed, FeedError> {
    let name = segment(Platform::Greenhouse, board)?;
    let path = format!("/v1/boards/{}/jobs?content=true", encode(&name));
    let text = client.get(Platform::Greenhouse, board, DEFAULT_ORIGIN, &path)?;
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
    fn into_job(self, company: &str) -> Option<Job> {
        Some(Job {
            title: usable(self.title)?,
            company: company.to_string(),
            company_name: self.company_name.as_deref().and_then(sent_name),
            requisition_id: id_text(self.id),
            url: web_link(self.absolute_url)?,
            location: self.location.and_then(|named| usable(named.name)),
            description: usable(self.content),
            posted_at: self
                .first_published
                .as_deref()
                .and_then(dates::from_rfc3339),
            ..Job::default()
        })
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Greenhouse,
        board: board.to_string(),
    }
}
